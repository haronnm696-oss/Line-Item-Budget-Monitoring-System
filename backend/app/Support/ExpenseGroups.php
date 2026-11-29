<?php

namespace App\Support;

/**
 * The standard R&D Form B expense groups and sub-groups, the one list used
 * by the line item dialog (sent in the LIB setup state as `expense_groups`)
 * and by the server's validation. Any other group or sub-group ("Other…")
 * is allowed as text of at most OTHER_MAX characters, so unusual Form B
 * groups still work.
 */
final class ExpenseGroups
{
    public const OTHER_MAX = 80;

    /** category_type => standard expense groups, in Form B order. */
    public const GROUPS = [
        'PS' => ['Honoraria'],
        'MOOE' => [
            'Traveling Expenses',
            'Training Expenses',
            'Supplies and Materials Expenses',
            'Communication Expenses',
            'Professional Services',
            'Other Maintenance and Operating Expenses',
            'Utilities',
            'Printing and Binding Expenses',
        ],
    ];

    /** expense group => standard sub-groups. */
    public const SUBGROUPS = [
        'Supplies and Materials Expenses' => ['Office Supplies Expenses', 'Semi-Expendable Machinery and Equipment Expenses'],
        'Professional Services' => ['Other Professional Services'],
        'Other Maintenance and Operating Expenses' => ['Subscription Expenses'],
    ];

    /** The lists as the API sends them. */
    public static function toArray(): array
    {
        return ['groups' => self::GROUPS, 'subgroups' => self::SUBGROUPS, 'other_max' => self::OTHER_MAX];
    }

    /** A standard group typed in another case gets the list's spelling ("utilities" -> "Utilities"). */
    public static function canonicalGroup(?string $category, string $group): string
    {
        return self::match(self::GROUPS[$category] ?? [], $group);
    }

    /** The same for a sub-group of `group`. */
    public static function canonicalSubgroup(?string $group, string $subgroup): string
    {
        return self::match(self::SUBGROUPS[$group] ?? [], $subgroup);
    }

    /** True when `group` is a standard group of `category`. */
    public static function isStandardGroup(?string $category, ?string $group): bool
    {
        return in_array($group, self::GROUPS[$category] ?? [], true);
    }

    private static function match(array $list, string $text): string
    {
        foreach ($list as $name) {
            if (mb_strtolower($name) === mb_strtolower($text)) {
                return $name;
            }
        }

        return $text;
    }
}
