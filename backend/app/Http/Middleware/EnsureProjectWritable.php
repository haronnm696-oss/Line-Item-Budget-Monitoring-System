<?php

namespace App\Http\Middleware;

use App\Models\Document;
use App\Models\Project;
use Closure;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Request;

/**
 * An archived project is read-only (ProjectArchiveService): every write
 * (POST, PUT, PATCH, DELETE) that names the project or one of its records
 * is refused with 409, for every role. Reads pass unchanged, so its
 * reports, List of disbursements and audit log stay available.
 *
 * The project comes from the route ({project} or a record carrying
 * project_id, as in EnsureProjectAccess) or from a `project_id` in the
 * request body (Assign to project). The Restore route opts out with
 * withoutMiddleware('project.writable').
 */
class EnsureProjectWritable
{
    private const PROJECT_PARAMETERS = [
        'project', 'expense', 'payroll', 'payrollBatch', 'purchaseRequest', 'approval', 'tranche', 'projectTranche',
        'liquidation', 'document', 'libCategory', 'routingStep', 'personnel',
    ];

    public function handle(Request $request, Closure $next)
    {
        if (in_array($request->getMethod(), ['GET', 'HEAD', 'OPTIONS'], true)) {
            return $next($request);
        }

        $projectIds = [];
        $route = $request->route();
        if ($route) {
            foreach (self::PROJECT_PARAMETERS as $name) {
                $value = $route->parameter($name);
                if (! $value instanceof Model) {
                    continue;
                }
                $projectIds[] = match (true) {
                    $value instanceof Project => $value->getKey(),
                    $value instanceof Document => $value->projectId(),
                    default => $value->getAttribute('project_id'),
                };
            }
        }
        $bodyProject = $request->input('project_id');
        if (is_numeric($bodyProject)) {
            $projectIds[] = (int) $bodyProject;
        }

        $projectIds = array_values(array_unique(array_filter(array_map(
            fn ($id) => $id === null ? null : (int) $id,
            $projectIds
        ))));

        if ($projectIds !== [] && Project::query()->whereIn('id', $projectIds)->whereNotNull('archived_at')->exists()) {
            return response()->json([
                'message' => Project::ARCHIVED_READ_ONLY,
                'errors' => ['project' => [Project::ARCHIVED_READ_ONLY]],
            ], 409);
        }

        return $next($request);
    }
}
