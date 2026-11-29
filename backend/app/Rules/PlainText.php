<?php

namespace App\Rules;

use Illuminate\Contracts\Validation\Rule;

/**
 * One line of plain text: no control characters (line breaks, tabs, NUL…)
 * and no bidirectional override characters, which could hide or reorder
 * what is printed on Form B and in exports.
 */
class PlainText implements Rule
{
    public const PATTERN = '/[\p{Cc}\x{202A}-\x{202E}\x{2066}-\x{2069}]/u';

    public function passes($attribute, $value): bool
    {
        if (! is_string($value)) {
            return true; // other rules decide the type
        }

        return preg_match(self::PATTERN, $value) === 0;
    }

    public function message(): string
    {
        return 'Use letters, numbers and punctuation only (no line breaks or special characters).';
    }
}
