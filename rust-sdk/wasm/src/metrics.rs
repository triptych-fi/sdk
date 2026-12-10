//! Bindings for [`triptych_sdk_metrics`].

use alloy_primitives::{I256, U160, U256};
use serde::{Deserialize, Serialize};
use tsify::{Ts, Tsify};
use wasm_bindgen::prelude::*;

use super::{hex, input, js_error, output, parse};
use triptych_sdk_core::Side;
use triptych_sdk_core::calendar;
use triptych_sdk_flows::PerToken;
use triptych_sdk_metrics::lending::{self, LenderTotals, LendingMarket, MarketTotals};
use triptych_sdk_metrics::pnl::{
    self, ClosedVsHoldInput, DebtFlow, Deposit, ImpermanentLossInput, InterestPaid, LpInput, LpMetrics, OpenPnlInput,
    Pnl, PnlInput, VsHoldInput,
};
use triptych_sdk_metrics::portfolio::{self, NetPosition, NetValue, Summary, SummaryPosition};
use triptych_sdk_metrics::position::{self, Mark, MarkReceive, MarkedPosition, PoolPricing};
use triptych_sdk_metrics::prices;
use triptych_sdk_metrics::range_apr;
use triptych_sdk_metrics::rates::{self, DebtRate, MarketAprs};
use triptych_sdk_metrics::rewards::{self, FablesStream, StakedDepth, StakedRange};
use triptych_sdk_metrics::stats::{
    self, ActivityTotals, Leader, LeaderboardOrder, MarketOpen, MarketPricing, OpenPosition, StatsTrade,
};
use triptych_sdk_metrics::swap;
use triptych_sdk_metrics::swap_fees::{self, ProtocolFee};
use triptych_sdk_metrics::yields::{
    self, EditAprInput, MarketFlows, OpenEarnings, OpenEarningsInput, PositionApr, PositionAprInput, ValuedRate,
};

/// One token's USD price and a pool price.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct PoolPriceRequest {
    /// The pool's sqrt price.
    pub pool_sqrt_price_x96: U160,
    /// The token whose USD price is known.
    pub known: Side,
    /// Its USD price (1e18).
    pub known_price_wad: U256,
    /// Token0's decimals.
    pub decimals0: u8,
    /// Token1's decimals.
    pub decimals1: u8,
}

/// Both tokens' USD prices (1e18).
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct PoolPrices {
    /// Token0's.
    pub price0_wad: U256,
    /// Token1's.
    pub price1_wad: U256,
}

/// Both tokens' USD prices at a pool price: the known one as given, the other as the pool implies.
///
/// # Errors
///
/// Throws for a price over 256 bits.
#[wasm_bindgen(js_name = poolPrices)]
pub fn pool_prices(request: &Ts<PoolPriceRequest>) -> Result<Ts<PoolPrices>, JsError> {
    let r = input(request)?;
    let (price0_wad, price1_wad) = prices::pool_prices(
        r.pool_sqrt_price_x96,
        r.known,
        r.known_price_wad,
        r.decimals0,
        r.decimals1,
    )
    .map_err(js_error)?;
    output(&PoolPrices { price0_wad, price1_wad })
}

/// Borrows over cash plus borrows (1e18 = 100%), as hex.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen]
pub fn utilization(cash: &str, borrows: &str) -> Result<String, JsError> {
    Ok(hex(rates::utilization(parse(cash)?, parse(borrows)?).map_err(js_error)?))
}

/// A market's curve inputs at a utilization.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct MarketAprsRequest {
    /// The yearly rate at target (1e18 = 100%).
    pub rate_at_target_apr_wad: U256,
    /// Share of interest to the reserves.
    pub reserve_factor_wad: U256,
    /// Utilization (1e18 = 100%).
    pub utilization_wad: U256,
}

/// A market's borrow and supply APRs at a utilization.
///
/// # Errors
///
/// Throws for a reserve factor above 100%.
#[wasm_bindgen(js_name = marketAprs)]
pub fn market_aprs(request: &Ts<MarketAprsRequest>) -> Result<Ts<MarketAprs>, JsError> {
    let r = input(request)?;
    output(&rates::market_aprs(r.rate_at_target_apr_wad, r.reserve_factor_wad, r.utilization_wad).map_err(js_error)?)
}

/// A market and how its cash moves.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct MarketAprsAfterRequest {
    /// Its cash now.
    pub cash: U256,
    /// Its borrows.
    pub borrows: U256,
    /// The yearly rate at target.
    pub rate_at_target_apr_wad: U256,
    /// Share of interest to the reserves.
    pub reserve_factor_wad: U256,
    /// Cash added (a supply).
    pub cash_added: U256,
    /// Cash taken (a withdrawal or a borrow).
    pub cash_taken: U256,
}

/// A market's APRs after its cash moves.
///
/// # Errors
///
/// Throws for a reserve factor above 100%.
#[wasm_bindgen(js_name = marketAprsAfter)]
pub fn market_aprs_after(request: &Ts<MarketAprsAfterRequest>) -> Result<Ts<MarketAprs>, JsError> {
    let r = input(request)?;
    let aprs = rates::market_aprs_after(
        r.cash,
        r.borrows,
        r.rate_at_target_apr_wad,
        r.reserve_factor_wad,
        r.cash_added,
        r.cash_taken,
    );
    output(&aprs.map_err(js_error)?)
}

/// A debt read some seconds ago.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct AccrueDebtRequest {
    /// How its rate is known.
    pub rate: DebtRate,
    /// Seconds since the read.
    #[serde(with = "triptych_sdk_core::serde_num")]
    #[tsify(type = "string")]
    pub elapsed: u64,
    /// Owed at the read.
    pub assets: U256,
    /// Its USD value at the read.
    pub value_usd_wad: U256,
}

/// A debt and its value, grown.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct AccruedDebt {
    /// Owed now.
    pub assets: U256,
    /// Its USD value now, at the read's price.
    pub value_usd_wad: U256,
}

/// A debt grown by its interest since the read, as the contract accrues it.
///
/// # Errors
///
/// Throws where the rate math overflows (never for a real market).
#[wasm_bindgen(js_name = accrueDebt)]
pub fn accrue_debt(request: &Ts<AccrueDebtRequest>) -> Result<Ts<AccruedDebt>, JsError> {
    let r = input(request)?;
    let growth = rates::debt_growth(&r.rate, r.elapsed).map_err(js_error)?;
    output(&AccruedDebt {
        assets: rates::grown(r.assets, growth).map_err(js_error)?,
        value_usd_wad: rates::grown(r.value_usd_wad, growth).map_err(js_error)?,
    })
}

/// A position and how its pair is priced at its pool.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct MarkRequest {
    /// The pair's prices at the pool.
    pub pricing: PoolPricing,
    /// The position.
    pub position: MarkedPosition,
}

/// The position valued at its pool's price.
///
/// # Errors
///
/// Throws for an invalid range.
#[wasm_bindgen(js_name = markPosition)]
pub fn mark_position(request: &Ts<MarkRequest>) -> Result<Ts<Mark>, JsError> {
    let r = input(request)?;
    output(&position::mark(&r.pricing, &r.position).map_err(js_error)?)
}

/// Token amounts and how the pair is priced at its pool.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct ValueAtPoolRequest {
    /// The pair's prices at the pool.
    pub pricing: PoolPricing,
    /// Amounts of each token.
    pub amounts: PerToken<U256>,
}

/// The amounts in USD (1e18) at the pool's price, as hex.
///
/// # Errors
///
/// Throws on absurd amounts.
#[wasm_bindgen(js_name = valueAtPool)]
pub fn value_at_pool(request: &Ts<ValueAtPoolRequest>) -> Result<String, JsError> {
    let r = input(request)?;
    Ok(hex(position::value_at_pool(&r.pricing, r.amounts).map_err(js_error)?))
}

/// A position, its pool pricing and the pool's fee.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct MarkReceiveRequest {
    /// The pair's prices at the pool.
    pub pricing: PoolPricing,
    /// The position.
    pub position: MarkedPosition,
    /// The pool's fee (1e18 = 100%), paid on a swap for a short debt.
    pub swap_fee_wad: U256,
}

/// What closing the position now sends back, at the pool's price.
///
/// # Errors
///
/// Throws for a zero price.
#[wasm_bindgen(js_name = markReceive)]
pub fn mark_receive(request: &Ts<MarkReceiveRequest>) -> Result<Ts<MarkReceive>, JsError> {
    let r = input(request)?;
    output(&position::mark_receive(&r.pricing, &r.position, r.swap_fee_wad).map_err(js_error)?)
}

/// A position's profit or loss against what was put in.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen]
pub fn pnl(request: &Ts<PnlInput>) -> Result<Ts<Pnl>, JsError> {
    output(&pnl::pnl(&input(request)?).map_err(js_error)?)
}

/// An open position's profit or loss, from its mark and its ledger: the fee each borrow charged stays out of it.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = openPnl)]
pub fn open_pnl(request: &Ts<OpenPnlInput>) -> Result<Ts<Pnl>, JsError> {
    output(&pnl::open_pnl(&input(request)?).map_err(js_error)?)
}

/// The opening deposits and the pool price then.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct EntryPricesRequest {
    /// The opening deposits.
    pub deposits: Vec<Deposit>,
    /// Token0's decimals.
    pub decimals0: u8,
    /// Token1's decimals.
    pub decimals1: u8,
    /// The pool's price right after the open.
    pub entry_sqrt_price_x96: U160,
    /// The opening margin's value (USD, 1e18).
    pub opening_usd_wad: U256,
}

/// Both tokens' USD prices.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct UsdPrices {
    /// Token0's.
    pub usd0: f64,
    /// Token1's.
    pub usd1: f64,
}

/// Both tokens' USD prices at the open; undefined when the deposits are worth nothing.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = entryUsdPrices)]
pub fn entry_usd_prices(request: &Ts<EntryPricesRequest>) -> Result<Option<Ts<UsdPrices>>, JsError> {
    let r = input(request)?;
    let prices = pnl::entry_usd_prices(
        &r.deposits,
        r.decimals0,
        r.decimals1,
        r.entry_sqrt_price_x96,
        r.opening_usd_wad,
    );
    prices
        .map(|p| {
            output(&UsdPrices {
                usd0: p.token0,
                usd1: p.token1,
            })
        })
        .transpose()
}

/// What providing liquidity made against holding the tokens put in (USD), at today's prices; undefined before anything
/// was put in.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = positionVsHold)]
pub fn position_vs_hold(request: &Ts<VsHoldInput>) -> Result<Option<f64>, JsError> {
    Ok(pnl::position_vs_hold(&input(request)?))
}

/// Impermanent loss (USD, a loss is positive): the tokens that went into the liquidity, held, less what it holds now.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = impermanentLoss)]
pub fn impermanent_loss(request: &Ts<ImpermanentLossInput>) -> Result<Option<f64>, JsError> {
    Ok(pnl::impermanent_loss(&input(request)?))
}

/// What an ended position made against holding the tokens put in to its end (USD), at the exit price.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = closedVsHold)]
pub fn closed_vs_hold(request: &Ts<ClosedVsHoldInput>) -> Result<Option<f64>, JsError> {
    Ok(pnl::closed_vs_hold(&input(request)?))
}

/// What an ended position made (USD): what it paid out, the fees it collected apart from that and the rewards it
/// claimed, less what was put in.
#[wasm_bindgen(js_name = closedPnl)]
#[must_use]
pub fn closed_pnl(deposited_usd: f64, withdrawn_usd: f64, fees_usd: f64, rewards_usd: f64) -> f64 {
    pnl::closed_pnl(deposited_usd, withdrawn_usd, fees_usd, rewards_usd)
}

/// A position's debts' flows.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct InterestPaidRequest {
    /// One per debt asset.
    pub debts: Vec<DebtFlow>,
}

/// The interest each debt has cost.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = interestPaid)]
pub fn interest_paid(request: &Ts<InterestPaidRequest>) -> Result<Ts<InterestPaid>, JsError> {
    output(&pnl::interest_paid(&input(request)?.debts).map_err(js_error)?)
}

/// Size over margin (1e18 = 1x), as hex; zero without margin. `equity_usd_wad` is a decimal or hex int256.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = leverageWad)]
pub fn leverage_wad(size_usd_wad: &str, equity_usd_wad: &str) -> Result<String, JsError> {
    let equity: I256 = equity_usd_wad
        .parse()
        .map_err(|_| JsError::new("expected a decimal or 0x-hex int256"))?;
    Ok(hex(
        yields::leverage_wad(parse(size_usd_wad)?, equity).map_err(js_error)?
    ))
}

/// Rates and the values they apply to.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct AverageAprRequest {
    /// Each rate and its value.
    pub rates: Vec<ValuedRate>,
}

/// The value-weighted average rate, as hex.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = averageApr)]
pub fn average_apr(request: &Ts<AverageAprRequest>) -> Result<String, JsError> {
    Ok(hex(yields::average_apr(&input(request)?.rates).map_err(js_error)?))
}

/// What `amount` earns in a year at `apr_wad`, as hex.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen]
pub fn yearly(amount: &str, apr_wad: &str) -> Result<String, JsError> {
    Ok(hex(yields::yearly(parse(amount)?, parse(apr_wad)?).map_err(js_error)?))
}

/// `part` of `total` (1e18 = all), as hex.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = shareWad)]
pub fn share_wad(part: &str, total: &str) -> Result<String, JsError> {
    Ok(hex(yields::share_wad(parse(part)?, parse(total)?).map_err(js_error)?))
}

/// A market's borrows, rate and reserve factor.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct MarketFlowsRequest {
    /// What is borrowed.
    pub borrow_assets: U256,
    /// The borrow rate.
    pub borrow_apr_wad: U256,
    /// Share of interest to the reserves.
    pub reserve_factor_wad: U256,
}

/// A market's interest over a year, split between reserves and lenders.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = marketFlows)]
pub fn market_flows(request: &Ts<MarketFlowsRequest>) -> Result<Ts<MarketFlows>, JsError> {
    let r = input(request)?;
    output(&yields::market_flows(r.borrow_assets, r.borrow_apr_wad, r.reserve_factor_wad).map_err(js_error)?)
}

/// A pool's swap fees over a year, from those seen over `window_seconds`, times what LPs keep.
#[wasm_bindgen(js_name = feesPerYear)]
#[must_use]
pub fn fees_per_year(fees_24h_usd: f64, window_seconds: f64, keep: f64) -> f64 {
    yields::fees_per_year(fees_24h_usd, window_seconds, keep)
}

/// What a Triptych holder keeps of swap fees or rewards: the DEX's LP share (`keep`) less the protocol's cut.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = holderKeep)]
pub fn holder_keep(keep: f64, cut_wad: &str) -> Result<f64, JsError> {
    Ok(yields::holder_keep(keep, parse(cut_wad)?))
}

/// What a full-range position earned in fees over `seconds`, scaled to a year, over its value: from what the pool
/// paid each unit of liquidity in range in each token (the change in its fee growth, times 2^128) and its sqrt price.
/// Undefined without a window or a price.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = fullRangeApr)]
pub fn full_range_apr(
    fee_growth0_x128: &str,
    fee_growth1_x128: &str,
    sqrt_price_x96: &str,
    seconds: f64,
) -> Result<Option<f64>, JsError> {
    Ok(range_apr::full_range_apr(
        parse(fee_growth0_x128)?,
        parse(fee_growth1_x128)?,
        parse_sqrt(sqrt_price_x96)?,
        seconds,
    ))
}

/// Fee growth over windows of time, and the pool price it is valued at.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct TypicalFullRangeAprRequest {
    /// Each window's fee growth.
    pub windows: Vec<range_apr::FeeGrowthWindow>,
    /// The pool's sqrt price.
    pub sqrt_price_x96: U160,
}

/// `fullRangeApr` on a typical window: the median of the windows' rates, at the pool price. Undefined without any
/// window or a price.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = typicalFullRangeApr)]
pub fn typical_full_range_apr(request: &Ts<TypicalFullRangeAprRequest>) -> Result<Option<f64>, JsError> {
    let request = input(request)?;
    Ok(range_apr::typical_full_range_apr(
        &request.windows,
        request.sqrt_price_x96,
    ))
}

/// What staked liquidity earns in rewards a year at full range, over its value: `per_year_usd` paid to `liquidity`
/// staked in range, over what that liquidity is worth at full range at the pool's sqrt price, with token1 at
/// `token1_usd` a whole token of `decimals1` decimals. Undefined without liquidity or a price.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = fullRangeRewardsApr)]
pub fn full_range_rewards_apr(
    per_year_usd: f64,
    liquidity: &str,
    sqrt_price_x96: &str,
    token1_usd: f64,
    decimals1: u8,
) -> Result<Option<f64>, JsError> {
    Ok(range_apr::full_range_rewards_apr(
        per_year_usd,
        parse(liquidity)?,
        parse_sqrt(sqrt_price_x96)?,
        token1_usd,
        decimals1,
    ))
}

/// How many times more liquidity a dollar buys in a range than at full range, at the pool's sqrt price: 0 out of
/// range.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen]
pub fn concentration(sqrt_price_x96: &str, sqrt_pa_x96: &str, sqrt_pb_x96: &str) -> Result<f64, JsError> {
    Ok(range_apr::concentration(
        parse_sqrt(sqrt_price_x96)?,
        parse_sqrt(sqrt_pa_x96)?,
        parse_sqrt(sqrt_pb_x96)?,
    ))
}

/// The concentration of a range `below` and `above` the price, as fractions of it (0.05 = 5%); undefined for a range
/// with no width or a malformed one.
#[wasm_bindgen(js_name = concentrationOf)]
#[must_use]
pub fn concentration_of(below: f64, above: f64) -> Option<f64> {
    range_apr::concentration_of(below, above)
}

/// What a new position keeps of a range's APR once its own liquidity joins the pool's.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen]
pub fn dilution(pool_liquidity: &str, added: &str) -> Result<f64, JsError> {
    Ok(range_apr::dilution(parse(pool_liquidity)?, parse(added)?))
}

/// What a holder earns a year in a range while in range: the full-range APR times the range's concentration, times
/// what the holder keeps (the DEX's LP share less the protocol's cut).
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = rangeApr)]
pub fn range_apr_of(full_range_apr: f64, concentration: f64, keep: f64, cut_wad: &str) -> Result<f64, JsError> {
    Ok(range_apr::range_apr(
        full_range_apr,
        concentration,
        keep,
        parse(cut_wad)?,
    ))
}

/// A new range's fee APR over its size; undefined without size or liquidity.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = rangeFeeApr)]
pub fn range_fee_apr(
    fees_per_year_usd: f64,
    liquidity: &str,
    pool_liquidity: &str,
    size_usd: f64,
) -> Result<Option<f64>, JsError> {
    Ok(yields::range_fee_apr(
        fees_per_year_usd,
        parse(liquidity)?,
        parse(pool_liquidity)?,
        size_usd,
    ))
}

/// A position's yearly rates; undefined without size or margin.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = positionApr)]
pub fn position_apr(request: &Ts<PositionAprInput>) -> Result<Option<Ts<PositionApr>>, JsError> {
    yields::position_apr(&input(request)?)
        .map(|apr| output(&apr))
        .transpose()
}

/// A position's net yearly rate after an edit; undefined without margin.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = editApr)]
pub fn edit_apr(request: &Ts<EditAprInput>) -> Result<Option<f64>, JsError> {
    Ok(yields::edit_apr(&input(request)?))
}

/// A new position's projected earnings; undefined without margin.
///
/// # Errors
///
/// Throws on an absurd debt.
#[wasm_bindgen(js_name = openEarnings)]
pub fn open_earnings(request: &Ts<OpenEarningsInput>) -> Result<Option<Ts<OpenEarnings>>, JsError> {
    yields::open_earnings(&input(request)?)
        .map_err(js_error)?
        .map(|e| output(&e))
        .transpose()
}

/// A new position's inputs for its net yearly rate.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct OpenNetAprRequest {
    /// The range's fee APR.
    pub fee_apr: f64,
    /// The position's size (USD, 1e18).
    pub size_usd_wad: U256,
    /// Its debt.
    pub debt_usd_wad: U256,
    /// The debt's average rate.
    pub borrow_apr_wad: U256,
    /// The margin to rate against.
    pub margin_usd_wad: U256,
}

/// A new position's net yearly rate on its margin; undefined without margin.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = openNetApr)]
pub fn open_net_apr(request: &Ts<OpenNetAprRequest>) -> Result<Option<f64>, JsError> {
    let r = input(request)?;
    Ok(yields::open_net_apr(
        r.fee_apr,
        r.size_usd_wad,
        r.debt_usd_wad,
        r.borrow_apr_wad,
        r.margin_usd_wad,
    ))
}

/// A lender's booked interest and shares, and the live market.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct LenderEarnedRequest {
    /// Interest booked by the indexer (asset units; negative after bad debt).
    pub earned_assets: I256,
    /// The lender's shares as indexed.
    pub shares: U256,
    /// The booked rate (assets per 1e36 shares).
    pub last_rate: U256,
    /// The lender's assets now (zero with `live_shares` zero: no live read).
    pub live_assets: U256,
    /// The lender's shares now.
    pub live_shares: U256,
}

/// A lender's interest to date in asset units, as a decimal int256.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = lenderEarned)]
pub fn lender_earned(request: &Ts<LenderEarnedRequest>) -> Result<String, JsError> {
    let r = input(request)?;
    let earned = yields::lender_earned(r.earned_assets, r.shares, r.last_rate, r.live_assets, r.live_shares);
    Ok(earned.map_err(js_error)?.to_string())
}

/// A plain liquidity position's value, profit, comparison with holding, and fee APR.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = lpMetrics)]
pub fn lp_metrics(request: &Ts<LpInput>) -> Result<Ts<LpMetrics>, JsError> {
    output(&pnl::lp_metrics(&input(request)?))
}

/// What to approve for `amount`: 2% more and one wei, as hex.
///
/// # Errors
///
/// Throws for a malformed amount.
#[wasm_bindgen(js_name = approvalAmount)]
pub fn approval_amount(amount: &str) -> Result<String, JsError> {
    Ok(hex(
        triptych_sdk_flows::approval::approval_amount(parse(amount)?).map_err(js_error)?
    ))
}

/// Whether `allowance` is too low to spend `amount` (under the amount plus 1%).
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = needsApproval)]
pub fn needs_approval(amount: &str, allowance: &str) -> Result<bool, JsError> {
    Ok(triptych_sdk_flows::approval::needs_approval(
        parse(amount)?,
        parse(allowance)?,
    ))
}

/// USD value (1e18) of `amount` of a token at its USD price, rounded down, as hex.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = usdValue)]
pub fn usd_value(amount: &str, decimals: u8, price_wad: &str) -> Result<String, JsError> {
    Ok(hex(triptych_sdk_core::lens::usd(
        parse(amount)?,
        parse(price_wad)?,
        decimals,
    )
    .map_err(js_error)?))
}

/// A swap's fee to liquidity providers.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct LpFeeRequest {
    /// What the swapper paid in.
    pub amount_in: U256,
    /// The swap fee, in pips.
    pub fee_pips: u32,
    /// The protocol's cut.
    pub protocol: ProtocolFee,
}

/// The liquidity providers' fee on a swap's amount in, less the protocol's, as hex.
///
/// # Errors
///
/// Throws on an absurd amount.
#[wasm_bindgen(js_name = lpFee)]
pub fn lp_fee(request: &Ts<LpFeeRequest>) -> Result<String, JsError> {
    let r = input(request)?;
    Ok(hex(
        swap_fees::lp_fee(r.amount_in, r.fee_pips, r.protocol).map_err(js_error)?
    ))
}

/// What `liquidity` in range earns of `fee` paid to `active_liquidity`, as hex.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = feeShare)]
pub fn fee_share(fee: &str, liquidity: &str, active_liquidity: &str) -> Result<String, JsError> {
    Ok(hex(swap_fees::fee_share(
        parse(fee)?,
        parse(liquidity)?,
        parse(active_liquidity)?,
    )
    .map_err(js_error)?))
}

/// An account's positions.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct SummaryRequest {
    /// Each position's values.
    pub positions: Vec<SummaryPosition>,
}

/// An account's positions added up: margin, size, debt, fees, leverage and the lowest health.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = positionsSummary)]
pub fn positions_summary(request: &Ts<SummaryRequest>) -> Result<Ts<Summary>, JsError> {
    output(&portfolio::summary(&input(request)?.positions).map_err(js_error)?)
}

/// The share of a price history (0 to 1) the range `[lower, upper)` held the price.
#[wasm_bindgen(js_name = timeInRange)]
#[must_use]
pub fn time_in_range(times: &[f64], prices: &[f64], lower: f64, upper: f64) -> f64 {
    portfolio::time_in_range(times, prices, lower, upper)
}

/// `total` split across `weights` in proportion (decimal or hex strings), the parts adding up to `total`, as hex.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = splitProRata)]
pub fn split_pro_rata(total: &str, weights: Vec<String>) -> Result<Vec<String>, JsError> {
    let weights = weights
        .into_iter()
        .map(|weight| parse(&weight))
        .collect::<Result<Vec<_>, _>>()?;
    let parts = rewards::split_pro_rata(parse(total)?, &weights).map_err(js_error)?;
    Ok(parts.into_iter().map(hex).collect())
}

/// Whether US stock prices are live at `timestamp` (unix seconds), as the contracts' `MarketCalendar.isOpen`.
///
/// # Errors
///
/// Throws in the first hours of 1970, where the contract reverts.
#[wasm_bindgen(js_name = isMarketOpen)]
pub fn is_market_open(timestamp: f64) -> Result<bool, JsError> {
    calendar::is_open(whole_seconds(timestamp)).map_err(js_error)
}

/// When US stock prices are next live (unix seconds): `timestamp` itself while they are, else the next session's
/// start, always 20:00 New York.
///
/// # Errors
///
/// As `isMarketOpen`.
#[wasm_bindgen(js_name = nextMarketOpen)]
pub fn next_market_open(timestamp: f64) -> Result<f64, JsError> {
    let next = calendar::next_open(whole_seconds(timestamp)).map_err(js_error)?;
    Ok(f64::from(U256::from(next)))
}

/// A sqrt price (Q96) from a decimal or 0x-hex string.
fn parse_sqrt(value: &str) -> Result<U160, JsError> {
    value
        .parse()
        .map_err(|_| JsError::new("expected a decimal or 0x-hex sqrt price"))
}

/// Whole seconds of a JavaScript number: negative or not a number is 0.
fn whole_seconds(seconds: f64) -> u64 {
    if seconds.is_finite() && seconds > 0.0 {
        // Saturates at u64::MAX, which no span of seconds reaches
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let whole = seconds as u64;
        whole
    } else {
        0
    }
}

/// A pool's staked ranges and where its price is.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct StakedDepthRequest {
    /// The pool's staked ranges.
    pub ranges: Vec<StakedRange>,
    /// The pool's tick.
    pub tick: i32,
    /// The pool's sqrt price.
    pub sqrt_price_x96: U160,
}

/// The staked liquidity in range and what it holds in token1 at the pool price.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = stakedDepth)]
pub fn staked_depth(request: &Ts<StakedDepthRequest>) -> Result<Ts<StakedDepth>, JsError> {
    let r = input(request)?;
    output(&rewards::staked_depth(&r.ranges, r.tick, r.sqrt_price_x96).map_err(js_error)?)
}

/// A Fables pool's FABLES APR as Fables' app shows it, over the pool's in-range TVL; undefined without it, staked
/// liquidity or its depths.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = fablesPoolApr)]
pub fn fables_pool_apr(stream: &Ts<FablesStream>, active_tvl_usd: f64) -> Result<Option<f64>, JsError> {
    Ok(rewards::fables_pool_apr(&input(stream)?, active_tvl_usd))
}

/// USD a year of FABLES to `liquidity` staked in a Fables pool while in range; undefined without liquidity.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = fablesRewardsPerYear)]
pub fn fables_rewards_per_year(
    stream: &Ts<FablesStream>,
    liquidity: &str,
    adding: bool,
) -> Result<Option<f64>, JsError> {
    Ok(rewards::fables_rewards_per_year(
        &input(stream)?,
        parse(liquidity)?,
        adding,
    ))
}

/// The amount of a token worth `usd_wad` at its USD price, rounded down (zero at a zero price), as hex.
///
/// # Errors
///
/// Throws for a malformed number.
#[wasm_bindgen(js_name = amountForUsd)]
pub fn amount_for_usd(usd_wad: &str, decimals: u8, price_wad: &str) -> Result<String, JsError> {
    Ok(hex(triptych_sdk_core::lens::amount_for_usd(
        parse(usd_wad)?,
        parse(price_wad)?,
        decimals,
    )
    .map_err(js_error)?))
}

/// The share of a swap's value lost between what is paid and what is received, both in USD (0.01 is 1%).
#[wasm_bindgen(js_name = priceImpact)]
#[must_use]
pub fn price_impact(paid_usd: f64, received_usd: f64) -> f64 {
    swap::price_impact(paid_usd, received_usd)
}

/// A pool's spread as a share of its price, from its fee as a share: about twice the fee.
#[wasm_bindgen(js_name = spread)]
#[must_use]
pub fn spread(fee: f64) -> f64 {
    swap::spread(fee)
}

/// About what to sell to receive `wanted`, from the two tokens' USD prices, with 0.3% on top.
///
/// # Errors
///
/// Throws for a price that is not positive.
#[wasm_bindgen(js_name = inputForOutputAtPrices)]
pub fn input_for_output_at_prices(
    wanted: &str,
    decimals_out: u8,
    decimals_in: u8,
    price_out_usd: f64,
    price_in_usd: f64,
) -> Result<String, JsError> {
    swap::input_for_output_at_prices(parse(wanted)?, decimals_out, decimals_in, price_out_usd, price_in_usd)
        .map(hex)
        .map_err(js_error)
}

/// Lending markets to add up.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct MarketTotalsRequest {
    /// The markets.
    pub markets: Vec<LendingMarket>,
}

/// Markets added up at their prices: supplied, borrowed, available, utilization, the best supply rate and the
/// highest borrow rate.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = marketTotals)]
pub fn market_totals(request: &Ts<MarketTotalsRequest>) -> Result<Ts<MarketTotals>, JsError> {
    output(&lending::market_totals(&input(request)?.markets).map_err(js_error)?)
}

/// A lender's supplies: each one's value and its market's supply rate.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct LenderTotalsRequest {
    /// The supplies.
    pub supplies: Vec<ValuedRate>,
}

/// A lender's supplies added up: their value, what they earn in a year and their average rate.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = lenderTotals)]
pub fn lender_totals(request: &Ts<LenderTotalsRequest>) -> Result<Ts<LenderTotals>, JsError> {
    output(&lending::lender_totals(&input(request)?.supplies).map_err(js_error)?)
}

/// What an account holds in the protocol.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct NetValueRequest {
    /// Its positions.
    pub positions: Vec<NetPosition>,
    /// What it has supplied to each lending deployment (USD, 1e18).
    pub lending_usd_wad: Vec<U256>,
}

/// An account's net value: its positions' margin with their uncollected fees and rewards, and lending.
///
/// # Errors
///
/// Throws on absurd values.
#[wasm_bindgen(js_name = accountNetValue)]
pub fn account_net_value(request: &Ts<NetValueRequest>) -> Result<Ts<NetValue>, JsError> {
    let r = input(request)?;
    output(&portfolio::net_value(&r.positions, &r.lending_usd_wad).map_err(js_error)?)
}

/// Trades over a window.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct TradesSinceRequest {
    /// The trades, any order.
    pub trades: Vec<StatsTrade>,
    /// The window's start (unix seconds): older trades are left out.
    pub since: u64,
}

/// The window's trades added up: count, volume, fees earned, liquidations and accounts.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = activityTotals)]
pub fn activity_totals(request: &Ts<TradesSinceRequest>) -> Result<Ts<ActivityTotals>, JsError> {
    let request = input(request)?;
    output(&stats::activity_totals(&request.trades, request.since))
}

/// Trades over a window, ranked by `order`.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct LeaderboardRequest {
    /// The trades, any order.
    pub trades: Vec<StatsTrade>,
    /// The window's start (unix seconds).
    pub since: u64,
    /// What to rank by.
    #[serde(default)]
    pub order: LeaderboardOrder,
}

/// The leaderboard.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct Leaderboard {
    /// Every account that traded in the window, best first.
    pub leaders: Vec<Leader>,
}

/// Every account that traded in the window, best first by fees earned or realized profit.
///
/// # Errors
///
/// Throws for a malformed input.
#[wasm_bindgen(js_name = leaderboard)]
pub fn leaderboard(request: &Ts<LeaderboardRequest>) -> Result<Ts<Leaderboard>, JsError> {
    let request = input(request)?;
    output(&Leaderboard {
        leaders: stats::leaderboard(&request.trades, request.since, request.order),
    })
}

/// Open positions and the markets that value them.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct OpenByMarketRequest {
    /// Every open position.
    pub positions: Vec<OpenPosition>,
    /// The markets to add them up for, in the order wanted back.
    pub markets: Vec<MarketPricing>,
}

/// What is open in each market.
#[derive(Debug, Clone, Serialize, Deserialize, Tsify)]
#[serde(rename_all = "camelCase")]
pub struct OpenByMarket {
    /// One entry per market asked for, in its order.
    pub markets: Vec<MarketOpen>,
}

/// Each market's open positions valued at its pool price and added up per direction (balanced, long, short, none).
///
/// # Errors
///
/// Throws for a malformed input, a zero price or an absurd value.
#[wasm_bindgen(js_name = openByMarket)]
pub fn open_by_market(request: &Ts<OpenByMarketRequest>) -> Result<Ts<OpenByMarket>, JsError> {
    let request = input(request)?;
    output(&OpenByMarket {
        markets: stats::open_by_market(&request.positions, &request.markets).map_err(js_error)?,
    })
}
