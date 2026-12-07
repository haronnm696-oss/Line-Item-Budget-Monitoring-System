<?php

namespace Database\Seeders;

use App\Services\AuditLogger;
use App\Models\Role;
use App\Models\User;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\Hash;

class DemoUsersSeeder extends Seeder
{
    /**
     * One account per person, one primary role per account.
     *
     * Demo password for every account is `password123` so each role can be
     * signed into with email + password.
     */
    /**
     * Seeded rows are not logged by the audit observers; seeders write
     * their own audit history where it matters.
     */
    public function run(): void
    {
        AuditLogger::muted(fn () => $this->seed());
    }

    private function seed(): void
    {
        $accounts = [
            [
                'first_name' => 'Rahana',
                'middle_name' => 'Mangotara',
                'last_name' => 'Bayabao',
                'title' => 'Dr.',
                'email' => 'program.leader@gmail.com',
                'employee_id' => 'MSU-05561',
                'position' => 'Program Leader, OVCRE',
                'college' => 'Other office / unit',
                'department' => 'Office of the Vice Chancellor for Research and Extension',
                'slug' => 'program-leader',
            ],
            [
                'first_name' => 'Aminah',
                'last_name' => 'Macarambon',
                'title' => 'Dr.',
                'email' => 'project.leader@gmail.com',
                'employee_id' => 'MSU-04182',
                'position' => 'Project Leader, Urban Mobility',
                'college' => 'College of Social Sciences and Humanities',
                'department' => 'Sociology',
                'slug' => 'project-leader',
            ],
            [
                'first_name' => 'Sittie Ayesah',
                'middle_name' => 'Pangarungan',
                'last_name' => 'Alonto',
                'title' => 'Dr.',
                'email' => 'project.leader2@gmail.com',
                'employee_id' => 'MSU-04183',
                'position' => 'Project Leader, Halal Goat Value Chain',
                'college' => 'College of Business Administration and Accountancy',
                'department' => 'Management',
                'slug' => 'project-leader',
            ],
            [
                'first_name' => 'Jamal',
                'last_name' => 'Macaraya',
                'title' => 'Engr.',
                'email' => 'project.leader3@gmail.com',
                'employee_id' => 'MSU-04184',
                'position' => 'Project Leader, Weaving Heritage Archive',
                'college' => 'College of Information and Computing Sciences',
                'department' => 'Information Sciences',
                'slug' => 'project-leader',
            ],
            [
                'first_name' => 'Norhaya',
                'middle_name' => 'Lucman',
                'last_name' => 'Dimakaling',
                'title' => 'Dr.',
                'email' => 'project.leader4@gmail.com',
                'employee_id' => 'MSU-04185',
                'position' => 'Project Leader, Community Nutrition',
                'college' => 'College of Health Sciences',
                'department' => 'Nursing',
                'slug' => 'project-leader',
            ],
            [
                'first_name' => 'Norjannah',
                'last_name' => 'Haron',
                'email' => 'assistant@gmail.com',
                'employee_id' => 'MSU-09214',
                'position' => 'Research Assistant',
                'college' => 'College of Business Administration and Accountancy',
                'department' => 'Accountancy',
                'slug' => 'research-assistant',
            ],
            [
                'first_name' => 'Faisal',
                'middle_name' => 'Abdullah',
                'last_name' => 'Sarip',
                'email' => 'finance@gmail.com',
                'employee_id' => 'MSU-03327',
                'position' => 'Finance/Admin Officer, OVCRE',
                'college' => 'Other office / unit',
                'department' => 'Office of the Vice Chancellor for Research and Extension',
                'slug' => 'finance-admin',
            ],
            [
                'first_name' => 'Sittie',
                'last_name' => 'Dimaporo',
                'email' => 'researcher@gmail.com',
                'employee_id' => 'MSU-11048',
                'position' => 'Researcher',
                'college' => 'College of Information and Computing Sciences',
                'department' => 'Computing Sciences',
                'slug' => 'researcher',
            ],
        ];

        foreach ($accounts as $account) {
            $role = Role::where('slug', $account['slug'])->first();
            if (! $role) {
                continue;
            }

            User::updateOrCreate(
                ['email' => strtolower($account['email'])],
                [
                    'first_name' => $account['first_name'],
                    // Some demo accounts have a middle name, some do not.
                    'middle_name' => $account['middle_name'] ?? null,
                    'last_name' => $account['last_name'],
                    // "Dr. Rahana M. Bayabao": the optional title, then User::displayName().
                    'name' => trim(($account['title'] ?? '') . ' ' . User::displayName(
                        $account['first_name'],
                        $account['middle_name'] ?? null,
                        $account['last_name']
                    )),
                    'employee_id' => $account['employee_id'],
                    'password' => Hash::make('password123'),
                    'position' => $account['position'],
                    'college' => $account['college'],
                    'department' => $account['department'],
                    'role_id' => $role->id,
                    'is_active' => true,
                    'email_verified_at' => now(),
                ]
            );
        }
    }
}
