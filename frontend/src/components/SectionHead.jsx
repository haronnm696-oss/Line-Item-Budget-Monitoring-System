/**
 * A numbered form section heading: small numbered circle, uppercase label,
 * divider line (styles: .ps-section-head in global.css). Shared by the New
 * project dialog and the Add / Edit personnel dialog.
 */
export default function SectionHead({ id, step, children }) {
  return (
    <h3 className="ps-section-head" id={id}>
      <span className="ps-step" aria-hidden="true">{step}</span>
      <span className="ps-section-label">{children}</span>
      <span className="ps-section-rule" aria-hidden="true" />
    </h3>
  );
}
