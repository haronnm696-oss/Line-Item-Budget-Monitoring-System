<?php

use App\Services\RoutingConversionService;
use Illuminate\Database\Migrations\Migration;

/**
 * Data only (no schema change): purchase requests and payroll made under the
 * old approvals move to document routing (RoutingConversionService; see
 * `php artisan workflow:convert-to-routing --dry-run`). Idempotent: running
 * it again changes nothing. Nothing is deleted.
 */
class ConvertPurchaseRequestsAndPayrollToRouting extends Migration
{
    public function up()
    {
        app(RoutingConversionService::class)->convert();
    }

    public function down()
    {
        // Not reversed: the records keep their routing state (the audit
        // trail has a "converted" entry with the old stage for each).
    }
}
