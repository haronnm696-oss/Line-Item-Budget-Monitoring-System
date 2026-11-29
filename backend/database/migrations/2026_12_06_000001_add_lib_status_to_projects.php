<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * LIB (Form B) approval: the Project Leader prepares the line items and
     * submits them; the Program Leader approves (locks) or returns them.
     * lib_status: draft | submitted | approved | returned.
     *
     * Additive only. The column default is "approved" so rows inserted
     * outside the set-up flow (seeders, imports, older code) keep working as
     * before; ProjectSetupService::createProject always sets "draft"
     * explicitly. Existing projects that already have line items stay
     * Approved (current projects keep working); those without any become
     * Draft so their Project Leader prepares the LIB.
     */
    public function up(): void
    {
        Schema::table('projects', function (Blueprint $table) {
            $table->string('lib_status', 20)->default('approved');
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->timestamp('lib_submitted_at')->nullable();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->timestamp('lib_decided_at')->nullable();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->text('lib_return_reason')->nullable();
        });

        $this->markExisting();
    }

    /** Projects with no line item become Draft; the others keep the Approved default. */
    public function markExisting(): void
    {
        DB::table('projects')
            ->whereNotExists(function ($query) {
                $query->select(DB::raw(1))
                    ->from('lib_categories')
                    ->whereColumn('lib_categories.project_id', 'projects.id');
            })
            ->update(['lib_status' => 'draft']);
    }

    public function down(): void
    {
        // Additive migration: columns are kept (production data).
    }
};
