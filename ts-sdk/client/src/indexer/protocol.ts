/** One day of the whole protocol, USD when it happened */
export interface ProtocolDay {
  /** The day's start, unix seconds */
  time: number;
  /** Interest borrowers paid */
  interestUsd: number;
  /** The protocol's share of it (reserves and borrow fees) */
  revenueUsd: number;
  /** The day's close */
  supplyUsd: number;
  borrowUsd: number;
  collateralUsd: number;
}

/** The LP collateral in one Triptych deployment */
export interface DeploymentTvl {
  /** The deployment's key, as in `deployments` */
  deployment: string;
  /** Every position's tokens at its pool's price now, in USD. Add the lending markets' cash for the deployment's TVL */
  lpUsd: number;
  /** Positions counted in `lpUsd` */
  positions: number;
  /** Positions left out: their pool isn't indexed or priced yet */
  unpriced: number;
}
