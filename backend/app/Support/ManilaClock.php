<?php

namespace App\Support;

use Illuminate\Support\Carbon;

/**
 * "Today" and "now" as the users see them: the Philippines (Asia/Manila).
 *
 * The app timezone stays UTC and timestamps are stored in UTC; use this only
 * where the code decides which calendar day, month or year it is, or shows
 * the time to a person. Between 00:00 and 08:00 Manila time the UTC date is
 * still yesterday, so now()->startOfDay() would be a day behind.
 */
final class ManilaClock
{
    public const TIMEZONE = 'Asia/Manila';

    /** Short label for times shown to people ("2026-12-18 07:30 PHT"). */
    public const LABEL = 'PHT';

    /** The current moment in Manila time (for display and Y/m/d parts). */
    public static function now(): Carbon
    {
        return Carbon::now(self::TIMEZONE);
    }

    /** Today's date in Manila, Y-m-d. */
    public static function todayString(): string
    {
        return self::now()->toDateString();
    }

    /**
     * Midnight of Manila's today, in the app timezone, so it compares
     * correctly with date columns (which load as midnight app time).
     */
    public static function today(): Carbon
    {
        return Carbon::createFromFormat('Y-m-d', self::todayString(), config('app.timezone'))->startOfDay();
    }

    /** "2026-12-18 07:30 PHT": the current Manila time for exports and reports. */
    public static function stamp(): string
    {
        return self::now()->format('Y-m-d H:i') . ' ' . self::LABEL;
    }
}
