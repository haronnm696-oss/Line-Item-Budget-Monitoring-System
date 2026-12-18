<?php

namespace App\Support;

/**
 * An archived project is read-only (ProjectArchiveService,
 * EnsureProjectWritable refuses every write). Payloads that offer actions
 * (`can_*` flags: Enter check, Approve, Edit, Submit…) pass through here so
 * the page shows none of them, and no confirmation dialog opens for an
 * action the server would refuse.
 */
final class ArchivedProject
{
    public const BLOCKED_TEXT = 'This project is archived and read-only.';

    /** Every `can_*` flag of $row (nested arrays included) set to false. */
    public static function lockActions(array $row): array
    {
        foreach ($row as $key => $value) {
            if (is_string($key) && str_starts_with($key, 'can_') && is_bool($value)) {
                $row[$key] = false;
            } elseif (is_array($value)) {
                $row[$key] = self::lockActions($value);
            }
        }

        return $row;
    }
}
