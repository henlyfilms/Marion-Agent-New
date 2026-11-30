import type { UniversalSkillsSnapshot } from "@marion/contracts/ipc";
import { type Accessor, createSignal, onSettled } from "solid-js";
import { skillsPort } from "./skills-port";

const NO_UNIVERSAL_SKILLS: ReadonlySet<string> = new Set();

export function createUniversalSkillIds(): Accessor<ReadonlySet<string>> {
  const [ids, setIds] = createSignal<ReadonlySet<string>>(NO_UNIVERSAL_SKILLS);
  onSettled(() => {
    let active = true;
    let pushed = false;
    const port = skillsPort();
    const apply = (snapshot: UniversalSkillsSnapshot) => {
      if (active) setIds(new Set(snapshot.skillIds));
    };
    const stop = port.onUniversalSkills((snapshot) => {
      pushed = true;
      apply(snapshot);
    });
    void port.getUniversalSkills().then(
      (snapshot) => {
        if (!pushed) apply(snapshot);
      },
      () => undefined,
    );
    return () => {
      active = false;
      stop();
    };
  });
  return ids;
}
