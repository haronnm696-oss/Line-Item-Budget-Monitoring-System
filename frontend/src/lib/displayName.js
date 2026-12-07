// A person's full name, the one format used everywhere: "First M. Last", or
// "First Last" with no middle name. The initial is the middle name's first
// letter, uppercased ("De la Paz" gives "D."). Same as the backend
// (User::displayName), which builds the saved `name`.

/** "D." for "De la Paz"; '' when blank or there is no letter. */
export function middleInitial(middle) {
  const match = String(middle ?? '').match(/\p{L}/u);
  return match ? `${match[0].toUpperCase()}.` : '';
}

export function displayName(first, middle, last) {
  return [String(first ?? '').trim(), middleInitial(middle), String(last ?? '').trim()]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ');
}

/**
 * First / Middle / Last for the Edit user form. Saved parts are used when
 * the account has them; an older account (no first and last name saved) has
 * its full name split: the last word is the last name, everything before it
 * the first name, so no word is lost and the rebuilt name stays the same.
 */
export function nameParts(user) {
  const first = String(user?.first_name ?? '').trim();
  const last = String(user?.last_name ?? '').trim();
  const middle = String(user?.middle_name ?? '').trim();
  if (first && last) return { first, middle, last };

  const words = String(user?.name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return { first: words[0] ?? '', middle, last: '' };
  return { first: words.slice(0, -1).join(' '), middle, last: words[words.length - 1] };
}
