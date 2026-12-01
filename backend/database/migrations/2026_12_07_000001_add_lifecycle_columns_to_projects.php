<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Project status lifecycle (ProjectLifecycleService). Planning, Ongoing,
     * Extended and For closeout are derived from the dates; Completed and
     * Terminated are stored in the existing `status` column by the Program
     * Leader. These columns record the no-cost extension and who closed the
     * project, when and why.
     *
     * Additive only, every column nullable (strict MySQL: no insert needs
     * them). One column per statement (TiDB, MySqlSchemaGrammar).
     */
    public function up(): void
    {
        Schema::table('projects', function (Blueprint $table) {
            $table->date('extended_end_date')->nullable();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->string('extension_reference', 255)->nullable();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->timestamp('completed_at')->nullable();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->foreignId('completed_by')->nullable()->constrained('users')->nullOnDelete();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->date('terminated_at')->nullable();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->foreignId('terminated_by')->nullable()->constrained('users')->nullOnDelete();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->text('termination_reason')->nullable();
        });
        Schema::table('projects', function (Blueprint $table) {
            $table->string('termination_reference', 255)->nullable();
        });
    }

    public function down(): void
    {
        // Additive migration: columns are kept (production data).
    }
};
