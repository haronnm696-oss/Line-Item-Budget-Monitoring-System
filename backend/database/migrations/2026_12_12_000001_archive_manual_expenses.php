<?php

use App\Services\RoutingConversionService;
use Illuminate\Database\Migrations\Migration;

/**
 * Data only (no schema change; expenses.workflow_status is a string): manual
 * expenses end. Older draft / returned expenses become "archived" (not
 * counted, still listed) and the purchase request items they held are open
 * again; pending expense escalations are closed. Submitted / approved ones
 * are left as they are: the Research Assistant enters their check
 * (RoutingConversionService; see `php artisan workflow:convert-to-routing
 * --dry-run`). Idempotent: running it again changes nothing. Nothing is
 * deleted.
 */
class ArchiveManualExpenses extends Migration
{
    public function up()
    {
        app(RoutingConversionService::class)->convert();
    }

    public function down()
    {
        // Not reversed: each archived expense has a "converted" audit entry
        // with its old stage.
    }
}
