<?php

namespace App\Console\Commands;

use App\Models\User;
use Illuminate\Console\Command;

/**
 * Rebuilds `name` ("First M. Last", User::displayName) for accounts that have
 * a middle name, so reports and signature lines use the one format. Accounts
 * without a middle name, or without a saved first and last name (older
 * accounts), are never touched. Dry run by default; --apply saves, and each
 * change is written to the audit trail by the User observer.
 */
class RecomputeUserNames extends Command
{
    protected $signature = 'lib:recompute-user-names
        {--apply : Save the new names (without it, only list them)}';

    protected $description = 'Rebuild the full name ("First M. Last") of users who have a middle name.';

    public function handle(): int
    {
        $apply = (bool) $this->option('apply');
        $changed = 0;

        User::query()
            ->whereNotNull('middle_name')->where('middle_name', '!=', '')
            ->whereNotNull('first_name')->where('first_name', '!=', '')
            ->whereNotNull('last_name')->where('last_name', '!=', '')
            ->orderBy('id')
            ->each(function (User $user) use ($apply, &$changed) {
                $name = $user->composedName();
                if ($name === '' || $name === $user->name) {
                    return;
                }

                $changed++;
                $this->line("#{$user->id}: \"{$user->name}\" -> \"{$name}\"");
                if ($apply) {
                    $user->name = $name;
                    $user->save();
                }
            });

        $this->info($apply
            ? "Updated {$changed} name(s)."
            : "Dry run: {$changed} name(s) would change. Run again with --apply to save.");

        return self::SUCCESS;
    }
}
