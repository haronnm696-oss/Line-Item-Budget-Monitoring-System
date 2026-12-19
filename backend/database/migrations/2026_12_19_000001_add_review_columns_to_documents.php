<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The Project Leader's review of a document a Research Assistant uploaded
 * (DocumentReviewService). It never holds up routing or the check.
 *
 *   review_status  new | reviewed | returned. NULL on every existing row,
 *                  which counts as "Reviewed" (Document::reviewStatus()).
 *   reviewed_by    the Project Leader who marked it reviewed or returned it
 *   reviewed_at    when
 *   review_note    why it was returned (required then)
 *
 * Additive only: every column is nullable with no data changed, and
 * down() drops nothing (production data).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('documents', 'review_status')) {
            Schema::table('documents', fn (Blueprint $t) => $t->string('review_status', 20)->nullable()->default(null));
        }
        if (! Schema::hasColumn('documents', 'reviewed_by')) {
            Schema::table('documents', fn (Blueprint $t) => $t->unsignedBigInteger('reviewed_by')->nullable()->default(null));
        }
        if (! Schema::hasColumn('documents', 'reviewed_at')) {
            Schema::table('documents', fn (Blueprint $t) => $t->timestamp('reviewed_at')->nullable()->default(null));
        }
        if (! Schema::hasColumn('documents', 'review_note')) {
            Schema::table('documents', fn (Blueprint $t) => $t->text('review_note')->nullable());
        }
    }

    public function down(): void
    {
        // Nothing is dropped: the review history stays with the documents.
    }
};
