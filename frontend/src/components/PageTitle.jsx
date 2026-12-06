/**
 * Eyebrow and page title, so every page puts them in the same place.
 * Goes inside `.pl-head > div`, before the project line or subtitle.
 */
export default function PageTitle({ eyebrow, title }) {
  return (
    <>
      {eyebrow && <div className="program-eyebrow">{eyebrow}</div>}
      <h1 className="program-h1">{title}</h1>
    </>
  );
}
