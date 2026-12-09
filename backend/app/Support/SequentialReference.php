<?php

namespace App\Support;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;

/**
 * The reference users see on a purchase request or a payroll batch:
 * PR-2026-001, PR-2026-002 … and PAY-2026-001 …, numbered one after the
 * other per project and per year of creation, never the database id.
 *
 * Stored in reference_no (unique per project) when the record is created;
 * the project row is locked first, so two records saved at once get
 * different numbers. Soft-deleted records keep theirs, so a number is never
 * handed out twice. Older records were numbered by the migration
 * 2026_12_13_000001_add_reference_no_to_purchase_requests_and_payroll_batches,
 * by date of creation.
 */
final class SequentialReference
{
    public const PURCHASE_REQUEST = 'PR';

    public const PAYROLL = 'PAY';

    /** "PR-2026-007" (three digits at least; PR-2026-1000 after 999). */
    public static function format(string $prefix, int $year, int $number): string
    {
        return sprintf('%s-%04d-%03d', $prefix, $year, $number);
    }

    /** The highest number the project used in that year (0 for none). */
    public static function lastNumber(string $table, string $prefix, int $projectId, int $year): int
    {
        $start = sprintf('%s-%04d-', $prefix, $year);

        return (int) DB::table($table)
            ->where('project_id', $projectId)
            ->where('reference_no', 'like', $start . '%')
            ->pluck('reference_no')
            ->map(fn ($reference) => (int) substr((string) $reference, strlen($start)))
            ->max();
    }

    /**
     * Give a new record its reference (from the model's creating hook).
     * Leaves a record that already has one alone. Runs inside the caller's
     * transaction, where the lock on the project row holds until commit.
     */
    public static function assign(Model $record, string $prefix): void
    {
        if ($record->getAttribute('reference_no') || ! $record->getAttribute('project_id')) {
            return;
        }

        $projectId = (int) $record->getAttribute('project_id');
        DB::table('projects')->where('id', $projectId)->lockForUpdate()->value('id');
        $year = (int) ($record->getAttribute('created_at') ?? now())->format('Y');

        $record->setAttribute('reference_no', self::format(
            $prefix,
            $year,
            self::lastNumber($record->getTable(), $prefix, $projectId, $year) + 1
        ));
    }
}
