<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Purchase requests and payroll batches get a reference numbered one after
 * the other per project and per year: PR-2026-001 …, PAY-2026-001 …
 * (App\Support\SequentialReference), instead of the database id.
 *
 * Additive only: one nullable column per table, unique per project. Older
 * records are numbered here by date of creation (then id), each in the year
 * it was created, after any number already given that year. Idempotent:
 * a record that has a number keeps it, so a second run changes nothing.
 * Soft-deleted purchase requests are numbered too, so no number is reused.
 */
return new class extends Migration
{
    private const TABLES = [
        'purchase_requests' => 'PR',
        'payroll_batches' => 'PAY',
    ];

    public function up(): void
    {
        foreach (array_keys(self::TABLES) as $table) {
            if (! Schema::hasColumn($table, 'reference_no')) {
                Schema::table($table, function (Blueprint $blueprint) {
                    $blueprint->string('reference_no', 20)->nullable();
                });
                Schema::table($table, function (Blueprint $blueprint) use ($table) {
                    $blueprint->unique(['project_id', 'reference_no'], $table . '_project_reference_unique');
                });
            }
        }

        foreach (self::TABLES as $table => $prefix) {
            $this->backfill($table, $prefix);
        }
    }

    /** Number the records that have none yet, oldest first. */
    public function backfill(string $table, string $prefix): void
    {
        $projectIds = DB::table($table)->whereNull('reference_no')->distinct()->pluck('project_id');

        foreach ($projectIds as $projectId) {
            DB::transaction(function () use ($table, $prefix, $projectId) {
                DB::table('projects')->where('id', $projectId)->lockForUpdate()->value('id');
                $rows = DB::table($table)->where('project_id', $projectId)->get(['id', 'reference_no', 'created_at']);

                // The highest number already given per year.
                $last = [];
                foreach ($rows->whereNotNull('reference_no') as $row) {
                    if (preg_match('/^' . $prefix . '-(\d{4})-(\d+)$/', (string) $row->reference_no, $m)) {
                        $last[$m[1]] = max($last[$m[1]] ?? 0, (int) $m[2]);
                    }
                }

                $unnumbered = $rows->whereNull('reference_no')
                    ->sortBy(fn ($row) => [(string) ($row->created_at ?? '9999'), (int) $row->id])
                    ->values();
                foreach ($unnumbered as $row) {
                    $year = $row->created_at ? substr((string) $row->created_at, 0, 4) : now()->format('Y');
                    $last[$year] = ($last[$year] ?? 0) + 1;
                    DB::table($table)->where('id', $row->id)
                        ->update(['reference_no' => sprintf('%s-%04d-%03d', $prefix, (int) $year, $last[$year])]);
                }
            });
        }
    }

    public function down(): void
    {
        foreach (array_keys(self::TABLES) as $table) {
            Schema::table($table, function (Blueprint $blueprint) use ($table) {
                $blueprint->dropUnique($table . '_project_reference_unique');
                $blueprint->dropColumn('reference_no');
            });
        }
    }
};
