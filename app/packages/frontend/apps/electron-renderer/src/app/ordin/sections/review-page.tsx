import './review-page.css';

import {
  ArrowLeftSmallIcon,
  ArrowRightSmallIcon,
  CollaborationIcon,
  ExportIcon,
  FolderIcon,
  LinkIcon,
  PinIcon,
  TableIcon,
} from '@blocksuite/icons/rc';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import {
  CaseOverview,
  type OverviewView,
  overviewViews,
  useCaseBrain,
} from '../case-overview';
import { useDocumentDock } from '../document-dock';
import { readinessCounts } from '../ui/file-readiness';
import { type SegOption, SegTabs, Status } from '../ui/kit';
import { matterSpendLine, useUsageSummary } from '../usage-summary';
import type {
  LibraryFile,
  Project,
  SectionPageProps,
} from '../workspace-state';
import { PageHeader } from './common';
import { DefenseReview, type FindingsView } from './defense-review';
import { HearingBinder } from './hearing-binder';
import { ReviewBrief } from './review-brief';
import { ReviewPeople } from './review-people';
import { RsIcon } from './review-suite-ui';
import { ReviewTimeline } from './review-timeline';

type Top = 'brief' | 'timeline' | 'people' | 'findings' | 'all';
type Place = {
  top: Top;
  overview?: OverviewView;
  findings?: FindingsView;
  hearing?: boolean;
};
const places: Record<string, Place> = {
  brief: { top: 'brief' },
  all: { top: 'all' },
  timeline: { top: 'timeline' },
  people: { top: 'people' },
  events: { top: 'all', overview: 'timeline' },
  names: { top: 'all', overview: 'people' },
  accounts: { top: 'people', overview: 'accounts' },
  conflicts: { top: 'all', overview: 'contradictions' },
  facts: { top: 'all', overview: 'facts' },
  questions: { top: 'all', overview: 'questions' },
  findings: { top: 'findings', findings: 'list' },
  suggestions: { top: 'findings', findings: 'suggestions' },
  charges: { top: 'findings', findings: 'charges' },
  byfile: { top: 'findings', findings: 'files' },
  witnesses: { top: 'findings', findings: 'witnesses' },
  document: { top: 'findings', findings: 'share' },
  hearing: { top: 'findings', hearing: true },
  more: { top: 'all' },
  check: { top: 'all', overview: 'review' },
  places: { top: 'all', overview: 'locations' },
  connections: { top: 'all', overview: 'connections' },
};
const overviewTab: Record<OverviewView, string> = {
  timeline: 'timeline',
  people: 'people',
  accounts: 'accounts',
  contradictions: 'conflicts',
  facts: 'facts',
  questions: 'questions',
  review: 'check',
  locations: 'places',
  connections: 'connections',
};
const findingsTab: Record<FindingsView, string> = {
  list: 'findings',
  suggestions: 'suggestions',
  charges: 'charges',
  files: 'byfile',
  witnesses: 'witnesses',
  share: 'document',
};

// One small request keeps the counts and Ordin's reading status current.
const summaryRequest = {
  section: 'review',
  query: '',
  offset: 0,
  size: 1,
  state: 'pending',
} as const;

const count = (n: number, one: string, many: string) =>
  n + ' ' + (n === 1 ? one : many);

function MoreRow({
  icon,
  name,
  detail,
  badge,
  onClick,
}: {
  icon: ReactNode;
  name: string;
  detail: string;
  badge?: ReactNode;
  onClick: () => void;
}) {
  return (
    <li>
      <button type="button" className="ok-row orv-more-row" onClick={onClick}>
        <span className="ok-row-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="ok-row-text">
          <span className="ok-row-name">{name}</span>
          <span className="ok-row-detail">{detail}</span>
        </span>
        <span className="ok-row-end">
          {badge}
          <ArrowRightSmallIcon aria-hidden="true" />
        </span>
      </button>
    </li>
  );
}

export function ReviewPage({
  project,
  state,
  update,
  navigate,
  tab,
}: { project: Project; tab?: string } & Pick<
  SectionPageProps,
  'state' | 'update' | 'navigate'
>) {
  const dock = useDocumentDock();
  const place = tab && Object.hasOwn(places, tab) ? places[tab] : places.brief;
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [compare, setCompare] = useState<string>();
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 150);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    setSearch('');
    setQuery('');
  }, [tab, project.id]);
  const go = (next: string) => {
    setSearch('');
    setQuery('');
    navigate({
      section: 'projects',
      id: 'review',
      projectId: project.id,
      tab: next,
    });
  };
  const files = useMemo(
    () => state.files.filter(f => f.projectId === project.id),
    [state.files, project.id]
  );
  const context = {
    files,
    project,
    update,
    go,
    onCompare: (id: string) => {
      setCompare(id);
      go('accounts');
    },
  };
  const work = !!place.findings;
  const hearing = !!place.hearing;
  const { brain, status, page, loading } = useCaseBrain(
    project.id,
    summaryRequest
  );
  const totals = page?.totals ?? {
    people: brain.people.length,
    timeline: brain.timeline.length,
    facts: brain.facts.length,
    contradictions: brain.contradictions.filter(
      entry =>
        entry.verification !== 'pending' && entry.verification !== 'dismissed'
    ).length,
    questions: brain.questions.length,
    review: 0,
  };
  const spend = matterSpendLine(useUsageSummary(project.id));

  // My findings and Hearing hold work in progress (a half-written finding,
  // findings chosen for a document, an exhibit on the audience screen), so
  // once opened they stay alive while the lawyer looks at another tab.
  const [opened, setOpened] = useState({ findings: false, hearing: false });
  useEffect(() => {
    if (work || hearing)
      setOpened(previous =>
        previous[hearing ? 'hearing' : 'findings']
          ? previous
          : { ...previous, [hearing ? 'hearing' : 'findings']: true }
      );
  }, [work, hearing]);
  const showFindings = opened.findings || work || hearing;
  const showHearing = opened.hearing || hearing;

  // A new tab starts at its top, like turning a page.
  const panel = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [tab]);

  const openSource = (file: LibraryFile, locator?: string) => {
    if (dock) dock.openDocument(file, locator);
    else
      navigate({
        section: 'library',
        projectId: project.id,
        id: file.id,
        locator,
      });
  };
  const openFiles = () =>
    navigate({ section: 'library', projectId: project.id });

  const tabs: SegOption<Top>[] = [
    { value: 'brief', label: 'Brief' },
    { value: 'timeline', label: 'Timeline' },
    { value: 'people', label: 'People' },
    { value: 'findings', label: 'My work' },
    { value: 'all', label: 'All entries' },
  ];
  // Ordin's reading status, as one plain sentence.
  const read = readinessCounts(files);
  const done = read.ready + read.saved;
  const pending = status?.pendingFiles ?? 0;
  const reading =
    (status?.state === 'running' || status?.state === 'queued') && pending > 0;
  const nothingYet =
    totals.timeline + totals.people + totals.facts + totals.questions === 0;
  let sentence: ReactNode;
  let action: ReactNode;
  if (status?.state === 'off') {
    sentence = (
      <Status tone="info">
        {nothingYet
          ? 'Choose a model in Settings to build this overview.'
          : 'Showing saved findings. Choose a model in Settings to update the overview.'}
      </Status>
    );
    action = (
      <button
        type="button"
        className="o-btn"
        onClick={() => navigate({ section: 'settings', id: 'evidence' })}
      >
        Open Settings
      </button>
    );
  } else if (!files.length) {
    sentence = (
      <Status tone="info">
        There are no files in this case yet. Add files and Ordin builds this
        page from them.
      </Status>
    );
    action = (
      <button
        type="button"
        className="o-btn"
        data-variant="primary"
        onClick={openFiles}
      >
        Add files
      </button>
    );
  } else if (status?.notice) {
    sentence = (
      <Status tone="warning">
        {status.notice}
        {pending > 0
          ? ' ' +
            count(pending, 'file is', 'files are') +
            ' awaiting overview checks.'
          : ''}
      </Status>
    );
  } else if (reading) {
    sentence = (
      <Status busy>
        Updating the overview for {count(pending, 'file', 'files')}…
      </Status>
    );
  } else if (pending > 0) {
    sentence = (
      <Status tone="info">
        {count(pending, 'file is', 'files are')} awaiting overview checks.
      </Status>
    );
  } else if (loading) {
    sentence = <Status busy>Opening what Ordin found…</Status>;
  } else if (nothingYet) {
    sentence = (
      <Status tone="info">
        Ordin has not found anything to show yet. This page fills in as it reads
        the files.
      </Status>
    );
  } else if (done === files.length) {
    sentence = (
      <Status tone="success">
        Built from{' '}
        {files.length === 1 ? 'the 1 file' : 'all ' + files.length + ' files'}{' '}
        in this case.
      </Status>
    );
  } else {
    sentence = (
      <Status tone="warning">
        Built from {done} of {files.length} files.{' '}
        {count(files.length - done, 'file needs', 'files need')} a look in
        Files.
      </Status>
    );
    action = (
      <button type="button" className="o-btn" onClick={openFiles}>
        Open Files
      </button>
    );
  }
  const overview = place.overview;
  const back =
    overview === 'accounts'
      ? ['people', 'Back to People']
      : overview
        ? ['more', 'Review tools']
        : undefined;
  return (
    <div className="orv ordin-rs" data-page>
      <PageHeader
        crumbs={[
          {
            label: project.name,
            onClick: () => navigate({ section: 'projects', id: project.id }),
          },
        ]}
        title="Review"
        action={
          <input
            className="ob-search"
            aria-label="Search all review entries"
            type="search"
            placeholder="Search all review entries"
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') setSearch('');
            }}
          />
        }
      />
      <section className="orv-summary" aria-label="Where this case stands">
        <div className="orv-summary-status" aria-live="polite">
          {sentence}
          {action}
        </div>
      </section>
      <SegTabs
        label="Review sections"
        options={tabs}
        value={query ? 'all' : place.top}
        onChange={go}
        idPrefix="orv"
        className="orv-tabs"
      />
      <div
        ref={panel}
        className="orv-panel"
        role="tabpanel"
        id="orv-panel"
        aria-labelledby={'orv-tab-' + (query ? 'all' : place.top)}
      >
        {query && <ReviewBrief key="search" {...context} all query={query} />}
        <div hidden={!!query} className="ob-content">
          {place.top === 'brief' && <ReviewBrief {...context} />}
          {place.top === 'all' && !overview && tab !== 'more' && (
            <ReviewBrief {...context} all />
          )}
          {place.top === 'timeline' && <ReviewTimeline {...context} />}
          {place.top === 'people' && !overview && <ReviewPeople {...context} />}
          {back && (
            <button
              type="button"
              className="ok-link orv-back"
              onClick={() => go(back[0])}
            >
              <ArrowLeftSmallIcon aria-hidden="true" />
              {back[1]}
            </button>
          )}
          {overview && (
            <CaseOverview
              projectId={project.id}
              files={state.files}
              update={update}
              view={overview}
              initialWitness={compare}
              onView={next => go(overviewTab[next])}
              onOpenFiles={openFiles}
            />
          )}
          {showFindings && (
            <div hidden={!work && !hearing}>
              <DefenseReview
                hearing={hearing}
                onHearing={() => go('hearing')}
                project={project}
                state={state}
                update={update}
                navigate={navigate}
                embedded
                view={place.findings ?? 'list'}
                onView={next => go(findingsTab[next])}
              />
            </div>
          )}
          {showHearing && (
            <div
              hidden={!hearing}
              id={hearing ? 'odf-panel' : undefined}
              role={hearing ? 'tabpanel' : undefined}
              aria-labelledby={hearing ? 'odf-tab-hearing' : undefined}
            >
              <HearingBinder
                project={project}
                state={state}
                update={update}
                openSource={openSource}
                openFiles={openFiles}
                openWitnesses={() => go('witnesses')}
              />
            </div>
          )}
          {tab === 'more' && (
            <>
              {' '}
              <button
                type="button"
                className="ok-link orv-back"
                onClick={() => go('all')}
              >
                Back to All entries
              </button>
              <div className="orv-more">
                <section aria-labelledby="orv-more-found">
                  <h2 className="ok-h2" id="orv-more-found">
                    More from Ordin’s reading
                  </h2>
                  <ul className="ok-list">
                    {(
                      [
                        'events',
                        'names',
                        'conflicts',
                        'facts',
                        'questions',
                        'check',
                      ] as const
                    ).map(k => {
                      const section = places[k].overview;
                      if (!section) return null;
                      const info = overviewViews[section];
                      return (
                        <MoreRow
                          key={k}
                          icon={<RsIcon.ShieldCheck />}
                          name={
                            k === 'check'
                              ? 'Source notes and decisions'
                              : info.title
                          }
                          detail={
                            k === 'check'
                              ? 'Inspect source readings, identity suggestions and previous decisions.'
                              : info.lede
                          }
                          onClick={() => go(k)}
                        />
                      );
                    })}
                    <MoreRow
                      icon={<RsIcon.Compare />}
                      name={overviewViews.accounts.title}
                      detail="Put two things one person said side by side, and get questions to ask them."
                      onClick={() => go('accounts')}
                    />
                    <MoreRow
                      icon={<PinIcon />}
                      name={overviewViews.locations.title}
                      detail="Locations with coordinates found in the files, in time order."
                      onClick={() => go('places')}
                    />
                    <MoreRow
                      icon={<LinkIcon />}
                      name={overviewViews.connections.title}
                      detail="Pick a person, an event or a file and see everything linked to it."
                      onClick={() => go('connections')}
                    />
                  </ul>
                </section>
                <section aria-labelledby="orv-more-work">
                  <h2 className="ok-h2" id="orv-more-work">
                    Tools for your own work
                  </h2>
                  <ul className="ok-list">
                    <MoreRow
                      icon={<TableIcon />}
                      name="Compare documents in a table"
                      detail="Ask the same questions of several files and see the answers side by side."
                      onClick={() =>
                        navigate({ section: 'tabular', projectId: project.id })
                      }
                    />
                    <MoreRow
                      icon={<RsIcon.Scale />}
                      name="Charges and what must be proved"
                      detail="Your findings grouped by charge: what supports each one and what undercuts it."
                      onClick={() => go('charges')}
                    />
                    <MoreRow
                      icon={<FolderIcon />}
                      name="Which files have findings"
                      detail="Every file in the case, and how many of your findings point to it."
                      onClick={() => go('byfile')}
                    />
                    <MoreRow
                      icon={<ExportIcon />}
                      name="Make a document from your findings"
                      detail="A hearing packet, a motion draft, a witness outline or a discovery request."
                      onClick={() => go('document')}
                    />
                    <MoreRow
                      icon={<CollaborationIcon />}
                      name="Client and team"
                      detail="Plea offers, summaries for your client, and work you hand to others."
                      onClick={() =>
                        navigate({
                          section: 'projects',
                          id: 'client-team',
                          projectId: project.id,
                        })
                      }
                    />
                  </ul>
                </section>
                {spend && (
                  <details className="ok-more" key={project.id}>
                    <summary>
                      What reading this case has used
                      <small>Model usage so far</small>
                    </summary>
                    <div className="ok-more-body orv-spend">{spend}</div>
                  </details>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
