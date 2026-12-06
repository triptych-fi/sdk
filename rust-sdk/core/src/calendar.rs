//! When US stock prices are published (`MarketCalendar.sol`): Sunday 20:00 to Friday 20:00 New York time, less
//! NYSE's holidays and the evenings of its early closes. Timestamps are unix seconds.

use crate::error::Result;
use crate::num::Checked;

const HOUR: u64 = 3_600;
const DAY: u64 = 86_400;
/// Shifts 20:00 New York to the next day's 00:00, so a session is one calendar day.
const SESSION_SHIFT: u64 = 14_400;
/// 17:00 New York, where prices end on an early close, on the shifted clock.
const EARLY_CLOSE: u64 = 75_600;
/// The longest closure is a weekend with a holiday on each side: no search for the next open goes further.
const LONGEST_CLOSURE_DAYS: u64 = 8;

const MON: u64 = 1;
const THU: u64 = 4;
const FRI: u64 = 5;
const SUN: u64 = 7;

/// Whether US stock prices are live at `timestamp`, as `MarketCalendar.isOpen`.
///
/// # Errors
///
/// [`crate::Error::Underflow`] in the first hours of 1970, where the contract reverts.
pub fn is_open(timestamp: u64) -> Result<bool> {
    let session = session_of(timestamp)?;
    let epoch_day = session / DAY;
    let weekday = weekday_of(epoch_day);
    if weekday > FRI {
        return Ok(false);
    }
    let (year, month, day) = date_of(epoch_day);
    if is_holiday(year, month, day, weekday, epoch_day)? {
        return Ok(false);
    }
    let evening = session % DAY >= EARLY_CLOSE;
    Ok(!(evening && is_early_close(month, day, weekday)))
}

/// When prices are next live: `timestamp` itself while they are, else the next session's start (always 20:00 New
/// York). No contract computes this: it is for showing a countdown.
///
/// # Errors
///
/// As [`is_open`].
pub fn next_open(timestamp: u64) -> Result<u64> {
    if is_open(timestamp)? {
        return Ok(timestamp);
    }
    let today = session_of(timestamp)? / DAY;
    for ahead in 1..=LONGEST_CLOSURE_DAYS {
        // The session day's 00:00 on the shifted clock is 20:00 New York the evening before
        let new_york = today.try_add(ahead)?.try_mul(DAY)?.try_sub(SESSION_SHIFT)?;
        // New York's offset at that moment, read at a UTC time within an hour of it
        let offset = new_york_offset(new_york.try_add(5_u64.try_mul(HOUR)?)?)?;
        let start = new_york.try_add(offset)?;
        if is_open(start)? {
            return Ok(start);
        }
    }
    Ok(timestamp)
}

/// `timestamp` on the clock a session is one calendar day of: New York time, moved forward four hours.
fn session_of(timestamp: u64) -> Result<u64> {
    timestamp.try_sub(new_york_offset(timestamp)?)?.try_add(SESSION_SHIFT)
}

/// `weekday` is Monday to Friday. A month's nth Monday or Thursday falls on days 7n - 6 to 7n.
fn is_holiday(year: u64, month: u64, day: u64, weekday: u64, epoch_day: u64) -> Result<bool> {
    let monday = weekday == MON;
    let friday = weekday == FRI;
    let third_monday = monday && (15..=21).contains(&day);
    Ok(match month {
        // New Year's Day, Martin Luther King Jr. Day
        1 => day == 1 || (day == 2 && monday) || third_monday,
        // Washington's Birthday
        2 => third_monday,
        // Good Friday
        3 | 4 => friday && epoch_day.try_add(2)? == easter(year),
        // Memorial Day
        5 => monday && day >= 25,
        // Juneteenth
        6 => observed(19, day, monday, friday),
        // Independence Day
        7 => observed(4, day, monday, friday),
        // Labor Day
        9 => monday && day <= 7,
        // Thanksgiving Day
        11 => weekday == THU && (22..=28).contains(&day),
        // Christmas Day
        12 => observed(25, day, monday, friday),
        _ => false,
    })
}

fn is_early_close(month: u64, day: u64, weekday: u64) -> bool {
    match month {
        11 => weekday == FRI && (23..=29).contains(&day),
        12 => day == 24 && weekday <= THU,
        7 => day == 3 && weekday <= THU,
        _ => false,
    }
}

/// A holiday fixed on `date`: that day, the Friday before a Saturday or the Monday after a Sunday.
fn observed(date: u64, day: u64, monday: bool, friday: bool) -> bool {
    day == date || (friday && day.checked_add(1) == Some(date)) || (monday && date.checked_add(1) == Some(day))
}

/// Seconds New York is behind UTC: 4 hours (EDT) from 02:00 EST (07:00 UTC) on March's 2nd Sunday to 02:00 EDT
/// (06:00 UTC) on November's 1st Sunday, else 5 hours (EST).
fn new_york_offset(timestamp: u64) -> Result<u64> {
    let (year, _, _) = date_of(timestamp / DAY);
    let dst_start = nth_sunday(year, 3, 2).try_mul(DAY)?.try_add(7_u64.try_mul(HOUR)?)?;
    let dst_end = nth_sunday(year, 11, 1).try_mul(DAY)?.try_add(6_u64.try_mul(HOUR)?)?;
    let summer = timestamp >= dst_start && timestamp < dst_end;
    if summer {
        4_u64.try_mul(HOUR)
    } else {
        5_u64.try_mul(HOUR)
    }
}

// The date arithmetic below is Solady's `DateTimeLib`, which is unchecked: nothing in it can overflow or go below
// zero for a `u64` timestamp, whose days and years are far inside `u64`.

/// Monday is 1, Sunday 7 (`DateTimeLib.weekday`).
#[allow(clippy::arithmetic_side_effects)]
const fn weekday_of(epoch_day: u64) -> u64 {
    (epoch_day % 7 + 3) % 7 + 1
}

/// The epoch day of a month's nth Sunday (`DateTimeLib.nthWeekdayInMonthOfYearTimestamp`, in days).
#[allow(clippy::arithmetic_side_effects)]
const fn nth_sunday(year: u64, month: u64, n: u64) -> u64 {
    let first = epoch_day_of(year, month, 1);
    first + (SUN - weekday_of(first)) + (n - 1) * 7
}

/// Year, month and day of an epoch day (`DateTimeLib.epochDayToDate`).
#[allow(clippy::arithmetic_side_effects)]
const fn date_of(epoch_day: u64) -> (u64, u64, u64) {
    let z = epoch_day + 719_468;
    let era = z / 146_097;
    let doe = z % 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    (year, month, day)
}

/// The epoch day of a date from 1970 on (`DateTimeLib.dateToEpochDay`).
#[allow(clippy::arithmetic_side_effects)]
const fn epoch_day_of(year: u64, month: u64, day: u64) -> u64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year / 400;
    let yoe = year % 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Easter Sunday of `year` as an epoch day: the first Sunday after the first full moon on or after 21 March (the
/// anonymous Gregorian algorithm). The contract checks this arithmetic and it never fails: every term stays
/// positive for any year. The letters are the algorithm's own, as the contract names them.
#[allow(clippy::arithmetic_side_effects, clippy::many_single_char_names)]
const fn easter(year: u64) -> u64 {
    let a = year % 19;
    let b = year / 100;
    let c = year % 100;
    let h = (19 * a + b - b / 4 - (b - (b + 8) / 25 + 1) / 3 + 15) % 30;
    let l = (32 + 2 * (b % 4) + 2 * (c / 4) - h - c % 4) % 7;
    let n = 114 + h + l - 7 * ((a + 11 * h + 22 * l) / 451);
    epoch_day_of(year, n / 31, n % 31 + 1)
}
