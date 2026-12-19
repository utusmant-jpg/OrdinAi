import './sections.css';

import type { SectionPageProps } from '../workspace-state';
import { Reviews } from './collections';
import { Library } from './library';
import { Projects } from './projects';
import { Workflows } from './workflows';

export function SectionPage(props: SectionPageProps) {
  const { route } = props;
  const View = {
    projects: Projects,
    library: Library,
    tabular: Reviews,
    workflows: Workflows,
    presentation: undefined,
    assistant: undefined,
    agents: undefined,
    settings: undefined,
    tools: undefined,
  }[route.section];
  if (!View) return null;
  return (
    <div className="ordin-sections-scroll">
      <div
        className="ordin-sections"
        key={JSON.stringify([route.section, route.id, route.projectId])}
      >
        <View {...props} />
      </div>
    </div>
  );
}
