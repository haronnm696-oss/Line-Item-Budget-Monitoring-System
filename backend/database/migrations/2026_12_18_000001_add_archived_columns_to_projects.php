<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Archive a project (ProjectArchiveService): the Program Leader archives a
     * Completed or Terminated project and may restore it. archived_at is null
     * for every project that is not archived; archived_by is who archived it.
     *
     * Additive only, both columns nullable (strict MySQL: no insert needs
     * them). One column per statement (TiDB, MySqlSchemaGrammar). Nothing is
     * dropped or renamed.
     */
    public function up(): void
    {
        if (! Schema::hasColumn('projects', 'archived_at')) {
            Schema::table('projects', function (Blueprint $table) {
                $table->timestamp('archived_at')->nullable();
            });
        }
        if (! Schema::hasColumn('projects', 'archived_by')) {
            Schema::table('projects', function (Blueprint $table) {
                $table->foreignId('archived_by')->nullable()->constrained('users')->nullOnDelete();
            });
        }
    }

    public function down(): void
    {
        // Additive migration: columns are kept (production data).
    }
};
