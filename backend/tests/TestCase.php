<?php

namespace Tests;

use Carbon\Carbon;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;

abstract class TestCase extends BaseTestCase
{
    use CreatesApplication;

    /**
     * Fixed "today" for every test. Many fixtures use the period
     * 2026-01-01 .. 2026-12-31; the project status is derived from the
     * dates (ProjectLifecycleService) and spending is refused once a project
     * is past its end date (For closeout), so the real clock would make
     * those fixtures expire. Tests that need another day still call
     * Carbon::setTestNow() themselves.
     */
    public const TODAY = '2026-12-01 09:00:00';

    protected function setUp(): void
    {
        Carbon::setTestNow(Carbon::parse(self::TODAY));
        parent::setUp();
    }

    protected function tearDown(): void
    {
        parent::tearDown();
        Carbon::setTestNow();
    }
}
