<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * An expense can now come from a check issued for a purchase request or a
 * payroll batch (DisbursementRoutingService):
 *
 *   source            manual (recorded by hand, every existing row),
 *                     purchase_request or payroll. NOT NULL with a default so
 *                     strict MySQL accepts inserts that leave it out.
 *   check_no          the Cashier's check number
 *   date_issued       the date of the check
 *   payroll_batch_id  the paid payroll batch (one expense per PS line item)
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('expenses', 'source')) {
            Schema::table('expenses', fn (Blueprint $t) => $t->string('source', 20)->default('manual'));
        }
        if (! Schema::hasColumn('expenses', 'check_no')) {
            Schema::table('expenses', fn (Blueprint $t) => $t->string('check_no', 50)->nullable()->default(null));
        }
        if (! Schema::hasColumn('expenses', 'date_issued')) {
            Schema::table('expenses', fn (Blueprint $t) => $t->date('date_issued')->nullable()->default(null));
        }
        if (! Schema::hasColumn('expenses', 'payroll_batch_id')) {
            Schema::table('expenses', fn (Blueprint $t) => $t->foreignId('payroll_batch_id')->nullable()->default(null)->constrained('payroll_batches')->nullOnDelete());
        }
    }

    public function down(): void
    {
        // Only this migration's columns.
        if (Schema::hasColumn('expenses', 'payroll_batch_id')) {
            Schema::table('expenses', function (Blueprint $t) {
                $t->dropForeign(['payroll_batch_id']);
                $t->dropColumn('payroll_batch_id');
            });
        }
        foreach (['date_issued', 'check_no', 'source'] as $column) {
            if (Schema::hasColumn('expenses', $column)) {
                Schema::table('expenses', fn (Blueprint $t) => $t->dropColumn($column));
            }
        }
    }
};
