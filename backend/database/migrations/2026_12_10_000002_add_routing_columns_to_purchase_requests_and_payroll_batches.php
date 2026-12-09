<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Routing and check columns on purchase requests and payroll batches (all
 * nullable, or with a default, so existing rows and every insert stay valid):
 *
 *   current_office  the last office that received it (copy of routing_steps)
 *   routing_round   how many times routing started (0 = never)
 *   routed_at       when the current routing started
 *   check_no, date_issued, issued_by, issued_at   the Cashier's check, entered
 *                   by the Research Assistant; the record is then paid
 *
 * Payroll batches can now be cancelled too (purchase requests already have
 * cancelled_at / cancelled_by / cancel_reason).
 */
return new class extends Migration
{
    private const TABLES = ['purchase_requests', 'payroll_batches'];

    public function up(): void
    {
        foreach (self::TABLES as $name) {
            $this->add($name, 'current_office', fn (Blueprint $t) => $t->string('current_office', 20)->nullable()->default(null));
            $this->add($name, 'routing_round', fn (Blueprint $t) => $t->unsignedSmallInteger('routing_round')->default(0));
            $this->add($name, 'routed_at', fn (Blueprint $t) => $t->timestamp('routed_at')->nullable()->default(null));
            $this->add($name, 'check_no', fn (Blueprint $t) => $t->string('check_no', 50)->nullable()->default(null));
            $this->add($name, 'date_issued', fn (Blueprint $t) => $t->date('date_issued')->nullable()->default(null));
            $this->add($name, 'issued_by', fn (Blueprint $t) => $t->foreignId('issued_by')->nullable()->default(null)->constrained('users')->nullOnDelete());
            $this->add($name, 'issued_at', fn (Blueprint $t) => $t->timestamp('issued_at')->nullable()->default(null));
        }

        $this->add('payroll_batches', 'cancelled_at', fn (Blueprint $t) => $t->timestamp('cancelled_at')->nullable()->default(null));
        $this->add('payroll_batches', 'cancelled_by', fn (Blueprint $t) => $t->foreignId('cancelled_by')->nullable()->default(null)->constrained('users')->nullOnDelete());
        $this->add('payroll_batches', 'cancel_reason', fn (Blueprint $t) => $t->text('cancel_reason')->nullable());
    }

    public function down(): void
    {
        // Only this migration's columns.
        foreach (['cancelled_by', 'issued_by'] as $foreign) {
            foreach (self::TABLES as $name) {
                if (Schema::hasColumn($name, $foreign)) {
                    Schema::table($name, fn (Blueprint $t) => $t->dropForeign([$foreign]));
                }
            }
        }
        foreach (self::TABLES as $name) {
            foreach (['current_office', 'routing_round', 'routed_at', 'check_no', 'date_issued', 'issued_by', 'issued_at', 'cancelled_at', 'cancelled_by', 'cancel_reason'] as $column) {
                if ($name === 'purchase_requests' && str_starts_with($column, 'cancel')) {
                    continue;
                }
                if (Schema::hasColumn($name, $column)) {
                    Schema::table($name, fn (Blueprint $t) => $t->dropColumn($column));
                }
            }
        }
    }

    private function add(string $table, string $column, callable $define): void
    {
        if (! Schema::hasColumn($table, $column)) {
            Schema::table($table, fn (Blueprint $t) => $define($t));
        }
    }
};
