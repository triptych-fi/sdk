import { type Address, concatHex, encodeAbiParameters, type Hex, maxUint256, toHex } from "viem";
import { minBigInt } from "./swaps";

/** "Everything available": the router's balance for tokens, the user's balance for units and lender shares */
export const ALL = maxUint256;

/**
 * Position id 0 in an action: the position opened earlier in the same plan, or before any open the one the plan will
 * open next (`nextPositionId`)
 */
export const LAST_OPENED = 0n;

/** TriptychRouter.Action, in the contract's order */
export const Action = {
  Pull: 0,
  Open: 1,
  Increase: 2,
  Borrow: 3,
  Swap: 4,
  Repay: 5,
  Redeem: 6,
  CollectFees: 7,
  Compound: 8,
  Supply: 9,
  Withdraw: 10,
  Liquidate: 11,
  SwapForDebt: 12,
  OpenExact: 13,
  Authorize: 14,
  /** Posts Pyth price updates for the oracle; the app's plans don't use it */
  PostPrices: 15,
  Permit: 16,
  ClaimRewards: 17,
  SetStake: 18,
  /** Adds liquidity from the user's wallet straight to a position (`ALL` takes the whole balance) */
  IncreaseFromUser: 19,
  /**
   * Adds the most liquidity the user's amounts cover and pulls only what it takes. On the routers of the next
   * deployment: the live ones don't know it, and no plan here uses it yet
   */
  IncreaseExact: 20,
  CheckPosition: 21,
  RepayAtLeast: 22,
} as const;
/** One shared action code in `TriptychRouter.Action` (`0..127`) */
export type Action = (typeof Action)[keyof typeof Action];

/** First DEX-local router action code (`128..255`), scoped per DEX router */
export const DEX_ACTION_START = 128;

/** One token's allowance in a Permit2 `PermitBatch` */
export interface PermitDetails {
  token: Address;
  /** At most 2^160 - 1 */
  amount: bigint;
  /** Unix seconds after which the allowance can't be spent */
  expiration: number;
  /** The owner's Permit2 nonce for this token and spender (`permit2Allowance`) */
  nonce: number;
}

/** Permit2 allowances for one spender, as the owner signs them (`signPermitBatch`) */
export interface PermitBatch {
  details: readonly PermitDetails[];
  spender: Address;
  sigDeadline: bigint;
}

const PERMIT_BATCH_PARAM = {
  type: "tuple",
  components: [
    {
      name: "details",
      type: "tuple[]",
      components: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint160" },
        { name: "expiration", type: "uint48" },
        { name: "nonce", type: "uint48" },
      ],
    },
    { name: "spender", type: "address" },
    { name: "sigDeadline", type: "uint256" },
  ],
} as const;

/** Final state required on a router with CheckPosition. Pair debt is in token units, health and leverage in WAD. */
export interface PositionBounds {
  maxDebt0?: bigint;
  maxDebt1?: bigint;
  minUnits?: bigint;
  minHealthWad?: bigint;
  maxLeverageWad?: bigint;
}

/** What `TriptychRouter.execute` takes */
export interface EncodedPlan {
  actions: Hex;
  params: Hex[];
}

/**
 * Builds a list of router actions, run in order inside one lock (health is checked once, at the end).
 *
 * ```ts
 * const plan = new RouterPlan().pull(usdg, 2_000000n).supply(usdg, ALL);
 * ```
 */
export class RouterPlan {
  private readonly steps: { action: number; params: Hex }[] = [];
  private readonly pulled: { token: Address; amount: bigint }[] = [];

  /**
   * The most the plan takes from the account (`pull`, and an exact open's `fromUser`), a token taken twice listed once
   * with its total: what the router must be approved for
   */
  get pulls(): readonly { token: Address; amount: bigint }[] {
    const totals = new Map<string, { token: Address; amount: bigint }>();
    for (const { token, amount } of this.pulled) {
      const key = token.toLowerCase();
      const prev = totals.get(key);
      const sum = (prev?.amount ?? 0n) + amount;
      totals.set(key, { token: prev?.token ?? token, amount: minBigInt(sum, maxUint256) });
    }
    return [...totals.values()];
  }

  pull(token: Address, amount: bigint): this {
    this.add(Action.Pull, encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [token, amount]));
    this.pulled.push({ token, amount });
    return this;
  }

  /**
   * Mints a DEX position through the deployment's adapter with everything the router holds of `tokens`; what doesn't
   * fit comes back
   */
  open(adapterData: Hex, tokens: Address[], minimums: bigint[]): this {
    return this.add(
      Action.Open,
      encodeAbiParameters(
        [{ type: "bytes" }, { type: "address[]" }, { type: "uint256[]" }],
        [adapterData, tokens, minimums],
      ),
    );
  }

  /**
   * Opens `adapterData`'s exact liquidity (its mint data's `liquidity`), paying what it takes at the pool price: each
   * token from the router's balance first, then the wallet up to `fromUser`, then borrowed against the new position
   * up to `maxBorrow` (more reverts). `pair` is the position's two tokens, sorted: what `fromUser` is taken in
   */
  openExact(
    adapterData: Hex,
    pair: readonly [Address, Address],
    fromUser0: bigint,
    fromUser1: bigint,
    maxBorrow0: bigint,
    maxBorrow1: bigint,
  ): this {
    this.add(
      Action.OpenExact,
      encodeAbiParameters(
        [{ type: "bytes" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
        [adapterData, fromUser0, fromUser1, maxBorrow0, maxBorrow1],
      ),
    );
    if (fromUser0 > 0n) this.pulled.push({ token: pair[0], amount: fromUser0 });
    if (fromUser1 > 0n) this.pulled.push({ token: pair[1], amount: fromUser1 });
    return this;
  }

  /**
   * Makes the router the user's operator with their `setOperatorBySig` signature: on the market manager when `lending`
   * (withdrawals), else on the position manager (borrows, redeems, fees). Skipped when it already is one
   */
  authorize(lending: boolean, deadline: bigint, signature: { v: number; r: Hex; s: Hex }): this {
    return this.add(
      Action.Authorize,
      encodeAbiParameters(
        [{ type: "bool" }, { type: "uint256" }, { type: "uint8" }, { type: "bytes32" }, { type: "bytes32" }],
        [lending, deadline, signature.v, signature.r, signature.s],
      ),
    );
  }

  /**
   * Sets the user's Permit2 allowances for the router by their signature (`signPermitBatch`), so later pulls in the
   * same plan need no approval of the router itself. Skipped when the signature was already used
   */
  permit(batch: PermitBatch, signature: Hex): this {
    return this.add(Action.Permit, encodeAbiParameters([PERMIT_BATCH_PARAM, { type: "bytes" }], [batch, signature]));
  }

  /** Claims `id`'s rewards to the user (Fables; other routers revert `UnsupportedAction`) */
  claimRewards(id: bigint): this {
    return this.add(Action.ClaimRewards, encodeAbiParameters([{ type: "uint256" }], [id]));
  }

  /**
   * Appends a DEX-specific router action (`128..255`, defined on that DEX's router alone). Shared actions (`0..127`)
   * have their own methods on `RouterPlan`
   */
  dex(action: number, params: Hex): this {
    if (!Number.isInteger(action) || action < DEX_ACTION_START || action > 255) {
      throw new RangeError(`DEX action code must be an integer in ${DEX_ACTION_START}..255, got ${action}`);
    }
    return this.add(action, params);
  }

  /**
   * Stakes `id` for its DEX's rewards (`on`) or unstakes it, where the DEX has that switch (none today: every router
   * reverts `UnsupportedAction`)
   */
  setStake(id: bigint, on: boolean): this {
    return this.add(Action.SetStake, encodeAbiParameters([{ type: "uint256" }, { type: "bool" }], [id, on]));
  }

  /** `adapterData` reaches the adapter unread; every adapter today takes none */
  increase(id: bigint, amount0: bigint, amount1: bigint, min0 = 0n, min1 = 0n, adapterData: Hex = "0x"): this {
    return this.add(
      Action.Increase,
      encodeAbiParameters(
        [
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "bytes" },
        ],
        [id, amount0, amount1, min0, min1, adapterData],
      ),
    );
  }

  borrow(id: bigint, asset: Address, amount: bigint): this {
    return this.add(
      Action.Borrow,
      encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "uint256" }], [id, asset, amount]),
    );
  }

  /**
   * Sells `amountIn` of tokenIn (ALL: what the router holds) along `route` (`encodeV3Route`, `encodeV4Route` or
   * `encodeAggregatorRoute`); at least `amountOutMin` must come back
   */
  swap(tokenIn: Address, tokenOut: Address, amountIn: bigint, amountOutMin: bigint, route: Hex): this {
    return this.add(
      Action.Swap,
      encodeAbiParameters(
        [{ type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }],
        [tokenIn, tokenOut, amountIn, amountOutMin, route],
      ),
    );
  }

  /** Router action 22. Pay ALL and require at least minimum, capped at the actual debt. */
  repayAtLeast(id: bigint, asset: Address, minimum: bigint): this {
    return this.add(
      Action.RepayAtLeast,
      encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "uint256" }], [id, asset, minimum]),
    );
  }

  repay(id: bigint, asset: Address, amount: bigint): this {
    return this.add(
      Action.Repay,
      encodeAbiParameters([{ type: "uint256" }, { type: "address" }, { type: "uint256" }], [id, asset, amount]),
    );
  }

  /** `adapterData` reaches the adapter unread; every adapter today takes none, and none is needed to redeem */
  redeem(id: bigint, units: bigint, min0 = 0n, min1 = 0n, adapterData: Hex = "0x"): this {
    return this.add(
      Action.Redeem,
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }],
        [id, units, min0, min1, adapterData],
      ),
    );
  }

  collectFees(id: bigint): this {
    return this.add(Action.CollectFees, encodeAbiParameters([{ type: "uint256" }], [id]));
  }

  /** `adapterData` reaches the adapter unread; every adapter today takes none */
  compound(id: bigint, min0 = 0n, min1 = 0n, adapterData: Hex = "0x"): this {
    return this.add(
      Action.Compound,
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }],
        [id, min0, min1, adapterData],
      ),
    );
  }

  supply(asset: Address, amount: bigint): this {
    return this.add(Action.Supply, encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [asset, amount]));
  }

  withdraw(asset: Address, shares: bigint): this {
    return this.add(Action.Withdraw, encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [asset, shares]));
  }

  /**
   * Seizes to the user now and repays `repayAssets` of `asset` (ALL: the whole debt) from what the router holds when
   * the lock ends, so later actions can fund it
   */
  liquidate(borrower: Address, id: bigint, asset: Address, repayAssets: bigint): this {
    return this.add(
      Action.Liquidate,
      encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }],
        [borrower, id, asset, repayAssets],
      ),
    );
  }

  /**
   * Buys with `tokenIn` exactly what the router is short of the user's whole `asset` debt on `id`, along `route`
   * (tokenIn first), spending at most `maxIn` (ALL: what the router holds). Skips when the router already holds enough
   */
  swapForDebt(id: bigint, asset: Address, tokenIn: Address, maxIn: bigint, route: Hex): this {
    return this.add(
      Action.SwapForDebt,
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "bytes" }],
        [id, asset, tokenIn, maxIn, route],
      ),
    );
  }

  /** Must be last. Only supported on routers with action 21. Id 0 checks the position just opened. */
  checkPosition(id: bigint, bounds: PositionBounds): this {
    return this.add(
      Action.CheckPosition,
      encodeAbiParameters(
        [
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
        ],
        [
          id,
          bounds.maxDebt0 ?? ALL,
          bounds.maxDebt1 ?? ALL,
          bounds.minUnits ?? 0n,
          bounds.minHealthWad ?? 0n,
          bounds.maxLeverageWad ?? ALL,
        ],
      ),
    );
  }

  get length(): number {
    return this.steps.length;
  }

  encode(): EncodedPlan {
    return {
      actions: this.steps.length === 0 ? "0x" : concatHex(this.steps.map((s) => toHex(s.action, { size: 1 }))),
      params: this.steps.map((s) => s.params),
    };
  }

  private add(action: number, params: Hex): this {
    if (this.steps.at(-1)?.action === Action.CheckPosition) throw new Error("CheckPosition must be last");
    this.steps.push({ action, params });
    return this;
  }
}
