<?php

namespace App\Console\Commands;

use App\Services\RoutingConversionService;
use Illuminate\Console\Command;

/**
 * Moves purchase requests and payroll made under the old approvals to
 * document routing (RoutingConversionService). The migration
 * 2026_12_11_000001_convert_purchase_requests_and_payroll_to_routing runs it
 * on deploy; this command shows what it changes (--dry-run) or runs it again
 * (safe: a second run finds nothing).
 */
class ConvertToRouting extends Command
{
    protected $signature = 'workflow:convert-to-routing {--dry-run : Show what would change without writing anything}';

    protected $description = 'Move submitted / approved / returned purchase requests and payroll to document routing, close pending payroll escalations and mark their waiting notifications read.';

    public function handle(RoutingConversionService $conversion): int
    {
        $dryRun = (bool) $this->option('dry-run');
        $result = $conversion->convert($dryRun);

        $this->info($dryRun ? 'Dry run: nothing was written.' : 'Converted.');
        foreach ($result['lines'] as $line) {
            $this->line('  ' . $line);
        }
        $this->table(['What', 'Count'], collect($result['counts'])
            ->map(fn ($count, $what) => [str_replace('_', ' ', $what), $count])->values()->all());

        return self::SUCCESS;
    }
}
