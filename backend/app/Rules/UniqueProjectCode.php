<?php

namespace App\Rules;

use App\Models\Project;
use Illuminate\Contracts\Validation\Rule;

/**
 * A new project's code must not match an existing one, ignoring case and
 * surrounding spaces ("rp-2026-101 " = "RP-2026-101"). The message names the
 * project that already has it, the same text the New project dialog shows
 * while typing (frontend lib/projectForm.js duplicateCodeMessage).
 */
class UniqueProjectCode implements Rule
{
    private ?Project $existing = null;

    public function passes($attribute, $value): bool
    {
        if (! is_string($value) || trim($value) === '') {
            return true; // left to 'required' / 'string'
        }

        $this->existing = self::findExisting($value);

        return $this->existing === null;
    }

    /**
     * The project whose code matches, ignoring case and surrounding spaces,
     * or null (also for a blank code). Used by this rule and by
     * GET /api/program/projects/code-check, so both always agree.
     */
    public static function findExisting(?string $code): ?Project
    {
        $wanted = mb_strtolower(trim((string) $code));
        if ($wanted === '') {
            return null;
        }

        return Project::query()
            ->whereRaw('LOWER(TRIM(code)) = ?', [$wanted])
            ->first(['id', 'code', 'title']);
    }

    public function message(): string
    {
        return self::messageFor((string) $this->existing?->code, (string) $this->existing?->title);
    }

    public static function messageFor(string $code, string $title): string
    {
        return trim($code) . ' is already used by "' . $title . '". Use a different code.';
    }
}
