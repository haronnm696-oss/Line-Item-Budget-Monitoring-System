<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The role an applicant chose on Create account ("Role on the project").
 * Nullable: existing accounts and older pending registrations get NULL (the
 * Program Leader then still chooses the role when approving). role_id stays
 * NULL until approval, which is what marks the request as pending.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('users', 'requested_role_id')) {
            Schema::table('users', function (Blueprint $table) {
                $table->foreignId('requested_role_id')->nullable()->default(null)->after('role_id')
                    ->constrained('roles')->nullOnDelete();
            });
        }
    }

    public function down(): void
    {
        // Only this migration's foreign key and column.
        if (Schema::hasColumn('users', 'requested_role_id')) {
            Schema::table('users', function (Blueprint $table) {
                $table->dropForeign(['requested_role_id']);
                $table->dropColumn('requested_role_id');
            });
        }
    }
};
