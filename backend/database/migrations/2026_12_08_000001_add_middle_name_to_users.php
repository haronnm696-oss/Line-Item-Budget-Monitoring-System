<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Middle name (optional). Nullable with no default needed: existing rows get
 * NULL and their `name` is unchanged. `name` ("First M. Last") is built by
 * User::displayName(); php artisan lib:recompute-user-names rebuilds it for
 * accounts that have a middle name.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('users', 'middle_name')) {
            Schema::table('users', function (Blueprint $table) {
                $table->string('middle_name', 100)->nullable()->default(null)->after('first_name');
            });
        }
    }

    public function down(): void
    {
        // Requested explicitly for this column. Rolling back deletes every
        // saved middle name: never run it against production.
        if (Schema::hasColumn('users', 'middle_name')) {
            Schema::table('users', function (Blueprint $table) {
                $table->dropColumn('middle_name');
            });
        }
    }
};
