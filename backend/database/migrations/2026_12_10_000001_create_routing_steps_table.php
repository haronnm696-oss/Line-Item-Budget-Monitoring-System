<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Document routing: where a purchase request or a payroll batch is on its
 * way through the offices (OP, OVCRED, Budget, Accounting, Cashier). One row
 * per office reached, with the date the office received it. The offices have
 * no accounts: the Research Assistant records each step.
 *
 * `round` counts the routings of one record: when an office sends it back,
 * the record returns to draft and the next routing starts round + 1. Earlier
 * rounds stay as history.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('routing_steps')) {
            return;
        }

        Schema::create('routing_steps', function (Blueprint $table) {
            $table->id();
            $table->foreignId('project_id')->constrained()->cascadeOnDelete();
            $table->string('routable_type', 100);
            $table->unsignedBigInteger('routable_id');
            $table->unsignedSmallInteger('round')->default(1);
            $table->string('office', 20);
            $table->unsignedTinyInteger('sequence')->default(1);
            $table->date('received_at');
            $table->foreignId('recorded_by')->nullable()->default(null)->constrained('users')->nullOnDelete();
            $table->text('remarks')->nullable();
            $table->timestamps();

            $table->unique(['routable_type', 'routable_id', 'round', 'office'], 'routing_steps_unique');
            $table->index(['project_id', 'office']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('routing_steps');
    }
};
