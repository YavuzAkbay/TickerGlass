/** Name and one-line description of a rail entry; visible only while the rail is expanded. */
export function RailLabel({
  name,
  description,
  descriptionId,
}: {
  name: string;
  description: string;
  descriptionId: string;
}) {
  return (
    <span className="nav-label">
      <span className="nav-name">{name}</span>
      <span className="nav-desc" id={descriptionId}>
        {description}
      </span>
    </span>
  );
}
