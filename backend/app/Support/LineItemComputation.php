<?php

namespace App\Support;

/**
 * The optional Form B computation of a line item. It gives the FUNDER
 * amount; the implementing agency counterpart is entered separately and
 * added to it (allocated = counterpart + funder):
 *
 *   quantity x rate [per month|quarter] x periods = amount
 *   1 x 8,800/mo x 12 = 105,600
 *   "One (1) Project Leader @ ₱8,800.00/mo. x 12 mos."
 *
 * The line item dialog always saves a computation (checked()); older rows
 * may have none, so present() / amount() still treat it as optional there.
 * Periods default to 1 and one time has no rate period. Mirrored on the
 * frontend in src/lib/lineItemComputation.js and src/lib/lineItemForm.js.
 */
class LineItemComputation
{
    public const PERIODS = ['month', 'quarter'];

    /** The stored computation columns on lib_categories. */
    public const FIELDS = ['quantity', 'unit_description', 'rate', 'rate_period', 'periods'];

    /** Limits of the line item dialog (mirrored in frontend src/lib/lineItemForm.js). */
    public const QUANTITY_MAX = 9999;
    public const RATE_MAX = 99999999.99;
    public const PERIODS_MAX = 120;

    /**
     * The computation of a line item as it will be saved (the stored values
     * merged with the sent ones), checked as a whole: quantity 1–9,999, a
     * rate of ₱0 up to ₱99,999,999.99 (₱0 only for a counterpart-only item,
     * which ProjectSetupService checks), and periods that match "Paid":
     * Monthly / Quarterly need 1–120 periods; One time is 1 (stored as no
     * periods). Throws a ValidationException naming the field.
     *
     * @return array{quantity: int, rate: float, rate_period: ?string, periods: ?int}
     */
    public static function checked(array $row): array
    {
        $errors = [];
        $whole = fn ($value) => ! is_bool($value) && filter_var($value, FILTER_VALIDATE_INT) !== false;

        $quantity = $row['quantity'] ?? null;
        if (! self::filled($quantity)) {
            $errors['quantity'] = 'Enter the quantity.';
        } elseif (! $whole($quantity) || (int) $quantity < 1 || (int) $quantity > self::QUANTITY_MAX) {
            $errors['quantity'] = 'Enter a whole number from 1 to 9,999.';
        }

        $rate = $row['rate'] ?? null;
        if (! self::filled($rate)) {
            $errors['rate'] = 'Enter the rate.';
        } elseif (! is_numeric($rate) || (float) $rate < 0) {
            // ₱0 is allowed here (a counterpart-only item); the caller
            // requires a funder share or a counterpart above zero.
            $errors['rate'] = 'The rate cannot be negative.';
        } elseif ((float) $rate > self::RATE_MAX) {
            $errors['rate'] = 'The rate cannot be more than ₱99,999,999.99.';
        }

        $period = self::filled($row['rate_period'] ?? null) ? $row['rate_period'] : null;
        if ($period !== null && ! in_array($period, self::PERIODS, true)) {
            $errors['rate_period'] = 'Choose how often it is paid.';
        }
        $periods = $row['periods'] ?? null;
        if ($period !== null) {
            if (! self::filled($periods)) {
                $errors['periods'] = 'Enter the number of ' . $period . 's.';
            } elseif (! $whole($periods) || (int) $periods < 1 || (int) $periods > self::PERIODS_MAX) {
                $errors['periods'] = 'Enter a whole number from 1 to 120.';
            }
        } elseif (self::filled($periods) && (string) $periods !== '1') {
            $errors['periods'] = 'A one-time item is paid once. Choose Monthly or Quarterly for more periods.';
        }

        if ($errors) {
            throw \Illuminate\Validation\ValidationException::withMessages(array_map(fn ($message) => [$message], $errors));
        }

        return [
            'quantity' => (int) $quantity,
            'rate' => round((float) $rate, 2),
            'rate_period' => $period,
            'periods' => $period !== null ? (int) $periods : null,
        ];
    }

    private const PERIOD_WORDS = [
        'month' => ['/mo.', 'mo.', 'mos.'],
        'quarter' => ['/qtr.', 'qtr.', 'qtrs.'],
    ];

    /** True when the row carries a computation (quantity and rate). */
    public static function present(array $row): bool
    {
        return self::filled($row['quantity'] ?? null) && self::filled($row['rate'] ?? null);
    }

    /** quantity x rate x periods, or null without a computation. */
    public static function amount(array $row): ?float
    {
        if (! self::present($row)) {
            return null;
        }
        $periods = self::filled($row['periods'] ?? null) ? (int) $row['periods'] : 1;

        return round((int) $row['quantity'] * (float) $row['rate'] * $periods, 2);
    }

    /** "One (1) Project Leader @ ₱8,800.00/mo. x 12 mos.", or null. */
    public static function describe(array $row): ?string
    {
        if (! self::present($row)) {
            return null;
        }
        $quantity = (int) $row['quantity'];
        $unit = trim((string) ($row['unit_description'] ?? ''));
        $period = $row['rate_period'] ?? null;
        $words = self::PERIOD_WORDS[$period] ?? ['', '', ''];
        $text = ucfirst(self::words($quantity)) . " ({$quantity})" . ($unit !== '' ? " {$unit}" : '')
            . ' @ ₱' . number_format((float) $row['rate'], 2) . $words[0];

        if (self::filled($row['periods'] ?? null)) {
            $periods = (int) $row['periods'];
            $unitWord = $period ? ' ' . ($periods === 1 ? $words[1] : $words[2]) : '';
            $text .= " x {$periods}{$unitWord}";
        }

        return $text;
    }

    /** English words for a whole number (0 – 999,999,999). */
    public static function words(int $n): string
    {
        $ones = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
            'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
        $tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

        if ($n < 20) {
            return $ones[$n];
        }
        if ($n < 100) {
            return $tens[intdiv($n, 10)] . ($n % 10 ? '-' . $ones[$n % 10] : '');
        }
        if ($n < 1000) {
            return $ones[intdiv($n, 100)] . ' hundred' . ($n % 100 ? ' ' . self::words($n % 100) : '');
        }
        foreach ([1000000 => 'million', 1000 => 'thousand'] as $size => $name) {
            if ($n >= $size) {
                return self::words(intdiv($n, $size)) . " {$name}" . ($n % $size ? ' ' . self::words($n % $size) : '');
            }
        }

        return (string) $n;
    }

    private static function filled($value): bool
    {
        return $value !== null && $value !== '';
    }
}
