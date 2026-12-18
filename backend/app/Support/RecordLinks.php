<?php

namespace App\Support;

use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use Illuminate\Database\Eloquent\Model;

/**
 * Frontend links to one record (notifications and the Project Leader's
 * "Recent activity"). The Research Assistant and the Project Leader share
 * these pages; ?open= shows the record's panel.
 */
final class RecordLinks
{
    /** /purchase-requests?… or /payroll?… with the record's panel open. */
    public static function record(Model $record): string
    {
        if ($record instanceof PayrollBatch) {
            return '/payroll?project=' . $record->project_id . '&month=' . $record->monthKey() . '&open=payroll-' . $record->id;
        }
        if ($record instanceof PurchaseRequest) {
            return '/purchase-requests?project=' . $record->project_id . '&open=purchase_request-' . $record->id;
        }

        throw new \InvalidArgumentException('No page for this record.');
    }

    /** The List of disbursements of the project (where a check is listed). */
    public static function disbursements(int $projectId): string
    {
        return '/disbursements?project=' . $projectId;
    }

    /** The Documents page with this document selected. */
    public static function document(int $projectId, int $documentId): string
    {
        return '/documents?project=' . $projectId . '&doc=' . $documentId;
    }
}
