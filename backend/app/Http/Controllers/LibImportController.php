<?php

namespace App\Http\Controllers;

use App\Models\Project;
use App\Services\FormBImportService;
use App\Support\Csv;
use Illuminate\Http\Request;

/**
 * Form B line items from a CSV file (FormBImportService): the template, the
 * preview (dry run) and the import (confirm=true, the same file again).
 * Same policy as adding a line item: the project's Project Leader while
 * the LIB is Draft or Returned. Rate-limited per user (form-b-import).
 */
class LibImportController extends Controller
{
    public function __construct(private FormBImportService $imports)
    {
    }

    /** GET /api/projects/{project}/line-items/import-template */
    public function template(Project $project)
    {
        return response(Csv::render(FormBImportService::templateRows()), 200, Csv::headers(FormBImportService::TEMPLATE_NAME));
    }

    /**
     * POST /api/projects/{project}/line-items/import (multipart: file,
     * confirm?). Without confirm: the preview, nothing saved. With
     * confirm=1: the file is read and checked again and its ready rows added.
     */
    public function import(Request $request, Project $project)
    {
        $this->imports->authorize($project, $request->user());
        $request->validate([
            'file' => ['required', 'file', 'max:' . intdiv(FormBImportService::MAX_BYTES, 1024)],
        ], [
            'file.required' => 'Choose a CSV file.',
            'file.file' => 'Choose a CSV file.',
            'file.uploaded' => 'The file could not be uploaded. It may be larger than 1 MB.',
            'file.max' => 'The file is larger than 1 MB. Split it into smaller files.',
        ]);

        if (! $request->boolean('confirm')) {
            return response()->json($this->imports->preview($project, $request->file('file'), $request->user()));
        }

        $result = $this->imports->import($project, $request->file('file'), $request->user());
        $count = $result['imported'];

        return response()->json($result + [
            'message' => "Imported {$count} line " . ($count === 1 ? 'item' : 'items') . '.',
        ], 201);
    }
}
