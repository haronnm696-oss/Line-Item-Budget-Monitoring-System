<?php

namespace App\Support;

/**
 * Page size and page meta for the Program Leader's numbered lists (Audit log,
 * Users and roles). `per_page` is optional: 15 by default, kept between 5 and
 * 100 (a value outside that range is clamped, not refused, so no caller
 * breaks). The meta keeps `has_more` for callers that still read it.
 */
class Paging
{
    public const DEFAULT_PER_PAGE = 15;
    public const MIN_PER_PAGE = 5;
    public const MAX_PER_PAGE = 100;

    /** Validation rules for the `per_page` query parameter. */
    public static function rules(): array
    {
        return ['nullable', 'integer'];
    }

    /** The page size to use for a requested `per_page` (null: the default). */
    public static function perPage($requested): int
    {
        if ($requested === null || $requested === '') {
            return self::DEFAULT_PER_PAGE;
        }

        return max(self::MIN_PER_PAGE, min(self::MAX_PER_PAGE, (int) $requested));
    }

    /** The number of the last page: at least 1, even with no rows. */
    public static function lastPage(int $total, int $perPage): int
    {
        return max(1, (int) ceil($total / max(1, $perPage)));
    }

    /** total, page, per_page, last_page and has_more for one page. */
    public static function meta(int $total, int $page, int $perPage): array
    {
        return [
            'total' => $total,
            'page' => $page,
            'per_page' => $perPage,
            'last_page' => self::lastPage($total, $perPage),
            'has_more' => $page * $perPage < $total,
        ];
    }
}
