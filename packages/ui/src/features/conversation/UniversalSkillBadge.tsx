import { Badge, Globe2 } from "@marion/ui";
import { useText } from "@marion/ui/text";

export function UniversalSkillBadge() {
  const { t } = useText();
  return (
    <Badge variant="primary-light" class="universal-skill-badge">
      <Globe2 aria-hidden="true" />
      {t("skill.universal.badge")}
    </Badge>
  );
}

export function SkillGroupTitle(props: { label: string; count: number }) {
  const { format } = useText();
  return (
    <h4 class="skill-group-title">
      {props.label}
      <span class="skill-group-count">{format.number(props.count)}</span>
    </h4>
  );
}
