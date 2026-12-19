import { randomUUID } from 'node:crypto';

import {
  type AgentToolName,
  type CaseAction,
  type ModelToolCall,
  WORK_TOOL_NAMES,
} from '../../shared/ordin-models';
import { templateCatalogue } from '../work/visuals';

export const declarations = [
  {
    name: 'search_case_sources',
    description:
      'Find matching passages in the selected case documents using a short search phrase.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'read_case_passages',
    description:
      'Read exact excerpts from candidate passage IDs. Choose up to four IDs returned by search.',
    parameters: {
      type: 'object',
      properties: { passages: { type: 'array', items: { type: 'string' } } },
      required: ['passages'],
    },
  },
  {
    name: 'finish_case_search',
    description:
      'Finish searching when the available passages address the question or further search is unlikely to help.',
    parameters: { type: 'object', properties: {} },
  },
];
export const inspectDeclaration = {
  name: 'inspect_original',
  description:
    'Examine one bounded portion of an original cited in this turn. Choose the 1-based S reference, a specific frame, image, PDF page, or an audio interval of 1–60 seconds. For recording times convert mm:ss into seconds. Use this for questions about what the original contains or whether an interval is silent.',
  parameters: {
    type: 'object',
    properties: {
      source: { type: 'integer' },
      mode: { type: 'string', enum: ['audio', 'frame', 'image', 'pdf-page'] },
      start: { type: 'integer' },
      seconds: { type: 'integer' },
      page: { type: 'integer' },
    },
    required: ['mode'],
  },
};

export function caseAction(
  name: unknown,
  input: unknown
): CaseAction | undefined {
  if (name === 'finish_case_search') return { type: 'finish' };
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return;
    }
  }
  if (!input || typeof input !== 'object') return;
  const args = input as Record<string, unknown>;
  if (name === 'inspect_original') {
    const { mode, start, seconds, page, source } = args;
    const integer = (n: unknown, min: number, max: number): n is number =>
      typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max;
    if (source !== undefined && !integer(source, 1, 1000)) return;
    const ref = typeof source === 'number' ? { source } : {};
    if (mode === 'image') return { type: 'inspect', mode, ...ref };
    if (mode === 'pdf-page' && integer(page, 1, 10000))
      return { type: 'inspect', mode, page, ...ref };
    if (mode === 'frame' && integer(start, 0, 86400))
      return { type: 'inspect', mode, start, ...ref };
    if (mode === 'audio' && integer(start, 0, 86400) && integer(seconds, 1, 60))
      return { type: 'inspect', mode, start, seconds, ...ref };
    return;
  }
  if (
    name === 'search_case_sources' &&
    typeof args.query === 'string' &&
    args.query.trim()
  )
    return { type: 'search', query: args.query.trim().slice(0, 300) };
  if (name === 'read_case_passages' && Array.isArray(args.passages))
    return {
      type: 'read',
      passages: args.passages
        .filter(
          (id): id is string => typeof id === 'string' && /^P\d{1,8}$/.test(id)
        )
        .slice(0, 4),
    };
  return;
}

const WORK_TOOLS = new Set<AgentToolName>(WORK_TOOL_NAMES);
const locatorDescription =
  'A location exactly as it appeared in a passage, for example "Page 4", "OCR page 2" or "Audio 00:03:10–00:03:18".';
/** Case tools for a multi-step case answer. Every tool runs on the device. */
export const agentDeclarations: Record<
  AgentToolName,
  {
    name: AgentToolName;
    description: string;
    parameters: Record<string, unknown>;
  }
> = {
  search_case: {
    name: 'search_case',
    description:
      'Search every indexed passage of the matter, including recording transcripts, video frame observations, photo observations and PDF pages. Returns the best passages with S references. Optionally limit the search to some file IDs.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Words, names, phrases or a topic to look for.',
        },
        fileIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional file IDs from list_case_files.',
        },
      },
      required: ['query'],
    },
  },
  read_source: {
    name: 'read_source',
    description:
      'Read the full indexed text of one file around a location, a PDF page, or a recording time range. Returns the passages with S references.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string' },
        locator: { type: 'string', description: locatorDescription },
        page: { type: 'integer', description: 'A 1-based page number.' },
        start: {
          type: 'number',
          description: 'Start of a recording range, in seconds.',
        },
        end: {
          type: 'number',
          description: 'End of a recording range, in seconds.',
        },
      },
      required: ['fileId'],
    },
  },
  list_case_files: {
    name: 'list_case_files',
    description:
      'List the files in the matter with their IDs, kinds and how much of each has been prepared for search.',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['all', 'documents', 'recordings', 'videos', 'audio', 'photos'],
        },
      },
    },
  },
  inspect_original: {
    name: 'inspect_original',
    description:
      'Look again at one bounded part of an original: re-transcribe 1 to 60 seconds of audio, re-review one video frame, re-read one PDF page, or look at one photo. Use a file ID from a passage or list_case_files.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string' },
        mode: { type: 'string', enum: ['audio', 'frame', 'image', 'pdf-page'] },
        start: { type: 'integer', description: 'Seconds from the start.' },
        seconds: { type: 'integer', description: '1 to 60 seconds of audio.' },
        page: { type: 'integer' },
      },
      required: ['fileId', 'mode'],
    },
  },
  open_source: {
    name: 'open_source',
    description:
      'Show a file to counsel in the side pane beside the chat. For a video or audio recording give start in seconds: it opens there and starts playing. For a PDF give page. Use whenever counsel asks to show, open, play, watch or listen to something.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string' },
        start: {
          type: 'number',
          description: 'Recording time to start playing from, in seconds.',
        },
        page: { type: 'integer', description: 'A 1-based PDF page.' },
        locator: { type: 'string', description: locatorDescription },
      },
      required: ['fileId'],
    },
  },
  read_each_file: {
    name: 'read_each_file',
    description:
      'Read every file of one kind (or the given files) on its own, in full, and get a short summary and the main moments of each, with citations. Use it for questions about each or every video, recording, report or photo.',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['video', 'audio', 'recording', 'document', 'photo', 'all'],
          description:
            'Which files to read: video, audio, recording (video and audio), document (reports and PDFs), photo, or all.',
        },
        fileIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Only these files, when counsel named them.',
        },
      },
    },
  },
  make_work: {
    name: 'make_work',
    description:
      'Start a new work product for counsel: a Word document (docx), PowerPoint presentation (pptx), Excel workbook (xlsx), PDF (pdf) or picture (png). For simple Word drafts include paragraphs to write, check and deliver in one call. Otherwise returns its workId for office or draw_work.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['docx', 'pptx', 'xlsx', 'pdf', 'png'] },
        paragraphs: {
          type: 'array',
          items: { type: 'string' },
          description:
            'New docx only. Complete body paragraphs in order, including [S#] citations for case claims. Title and Draft label are automatic. If delivered, stop editing.',
        },
        title: {
          type: 'string',
          description:
            'The title counsel will see, also the file name, for example "Motion to Suppress - State v. Ruiz".',
        },
      },
      required: ['kind', 'title'],
    },
  },
  office: {
    name: 'office',
    description:
      'Change or read a docx, pptx or xlsx work product. Give operations (a batch, applied together), or view to read it back, or help to read the properties of an element.',
    parameters: {
      type: 'object',
      properties: {
        workId: { type: 'string' },
        operations: {
          type: 'array',
          description:
            'Operations applied in order, for example {"command":"add","parent":"/slide[1]","type":"shape","props":{"text":"...","x":"2cm","y":"4cm"}}.',
          items: {
            type: 'object',
            properties: {
              command: {
                type: 'string',
                enum: ['add', 'set', 'remove', 'move', 'swap', 'get', 'query'],
              },
              parent: { type: 'string' },
              path: { type: 'string' },
              type: { type: 'string' },
              selector: { type: 'string' },
              to: { type: 'string' },
              after: { type: 'string' },
              before: { type: 'string' },
              path2: { type: 'string' },
              props: {
                type: 'object',
                description: 'Property names and string values.',
              },
            },
            required: ['command'],
          },
        },
        view: {
          type: 'string',
          enum: ['outline', 'text', 'issues', 'stats', 'annotated'],
        },
        help: {
          type: 'string',
          description: 'For example "pptx shape" or "docx paragraph".',
        },
      },
      required: ['workId'],
    },
  },
  draw: {
    name: 'draw',
    description:
      'Draw a picture from self-contained HTML/SVG/CSS (inline script allowed, no web addresses): a timeline, diagram, chart, gallery, scene layout or anything counsel describes. Returns an asset name to place in work products (picture src "asset:NAME") and any layout problems to fix.',
    parameters: {
      type: 'object',
      properties: {
        html: { type: 'string' },
        width: { type: 'integer', description: 'Pixels, for example 1600.' },
        height: { type: 'integer', description: 'Pixels, for example 900.' },
        name: {
          type: 'string',
          description: 'A short name, for example "timeline".',
        },
      },
      required: ['html', 'width', 'height'],
    },
  },
  draw_work: {
    name: 'draw_work',
    description:
      'Set the full HTML of a pdf or png work product (pages for a PDF, one picture for a png). Replaces what was drawn before. Returns layout problems to fix.',
    parameters: {
      type: 'object',
      properties: {
        workId: { type: 'string' },
        html: { type: 'string' },
        width: { type: 'integer' },
        height: { type: 'integer' },
      },
      required: ['workId', 'html'],
    },
  },
  capture_frame: {
    name: 'capture_frame',
    description:
      'Take a still picture from a video at a time in seconds, or from a photo, optionally cropped to a region (0 to 1 from the top-left), such as a face or a badge. Returns an asset name and the passages at that moment for citation.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string' },
        seconds: { type: 'number' },
        track: {
          type: 'integer',
          description:
            'Video stream index from the cited frame locator, if specified.',
        },
        crop: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['x', 'y', 'width', 'height'],
        },
        name: { type: 'string' },
      },
      required: ['fileId'],
    },
  },
  route: {
    name: 'route',
    description:
      'Distance and travel time between two or more addresses or places. Returns a routeId for a route_map picture. Counsel is asked before the addresses are sent to the map service.',
    parameters: {
      type: 'object',
      properties: {
        places: {
          type: 'array',
          items: { type: 'string' },
          description: 'Addresses or place names in travel order.',
        },
        mode: { type: 'string', enum: ['driving', 'walking'] },
      },
      required: ['places'],
    },
  },
  locate: {
    name: 'locate',
    description:
      'Find where places are (addresses, buildings, businesses, intersections) for a places_map or radius_map picture. Returns a placesId. Counsel is asked before the places are sent to the map service.',
    parameters: {
      type: 'object',
      properties: {
        places: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'A full address or place name.',
              },
              note: {
                type: 'string',
                description:
                  'What the place is in the matter, with its marker.',
              },
              cite: {
                type: 'string',
                description: 'The S marker for this place, for example "[S4]".',
              },
            },
            required: ['query'],
          },
        },
      },
      required: ['places'],
    },
  },
  visual: {
    name: 'visual',
    description:
      "Put a finished, professionally designed picture in your reply by filling one of Ordin's designs with facts from the matter. One call; the picture appears under your answer. Choose the design that fits, write a title that states the finding, and give data in that design's shape, with each fact's S marker (in a cite field or in the text). Designs:\n" +
      templateCatalogue() +
      '\nWith asset true it makes a picture for a slide or a document instead (returns asset:NAME for an office picture operation).',
    parameters: {
      type: 'object',
      properties: {
        template: {
          type: 'string',
          description: 'The design name, for example swimlane_timeline.',
        },
        title: {
          type: 'string',
          description:
            'States the finding, for example "Ortiz arrived after the search, not before".',
        },
        subtitle: { type: 'string' },
        kicker: {
          type: 'string',
          description:
            'A short label above the title, for example "State v. Reyes".',
        },
        note: { type: 'string', description: 'A footnote, if needed.' },
        data: {
          type: 'object',
          description: "The design's data, in the shape listed for it.",
        },
        asset: {
          type: 'boolean',
          description:
            'true to make a picture for a file instead of the reply.',
        },
      },
      required: ['template', 'title', 'data'],
    },
  },
  check_work: {
    name: 'check_work',
    description:
      'Check a work product before delivery: file validity, layout problems (text cut off, overlapping, outside the slide or page), facts without a citation marker, markers that match no passage, and quotations that differ from their passage. Fix everything it reports.',
    parameters: {
      type: 'object',
      properties: { workId: { type: 'string' } },
      required: ['workId'],
    },
  },
  deliver_work: {
    name: 'deliver_work',
    description:
      'Finish a work product: turns citation markers into citations, prepares the pages for counsel and shows the work under your reply. Call after check_work.',
    parameters: {
      type: 'object',
      properties: { workId: { type: 'string' } },
      required: ['workId'],
    },
  },
  show: {
    name: 'show',
    description:
      'Put one picture you draw yourself in your reply to counsel, for something none of the visual designs covers. Give self-contained HTML/SVG/CSS (inline script allowed, no web addresses; pictures as asset:NAME), or asset to show a picture already made (such as the route map). Returns layout problems to fix; call again with the same title after fixing them.',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description:
            'A short title, for example "Lebanon PD to 439 E. Mulberry St."',
        },
        html: { type: 'string' },
        asset: {
          type: 'string',
          description: 'asset:NAME of a picture already made.',
        },
        width: { type: 'integer', description: 'Pixels, default 1200.' },
        height: { type: 'integer', description: 'Pixels, default 700.' },
      },
      required: ['title'],
    },
  },
  case_brain: {
    name: 'case_brain',
    description:
      'Get the overview of the matter that was prepared on the device, focused on a question, with citations.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string' } },
      required: ['question'],
    },
  },
};

// Keep tool schemas aligned with the standalone system prompt. The case
// catalogue includes mandatory source markers and unavailable evidence tools.
const standaloneDescriptions: Partial<Record<AgentToolName, string>> = {
  visual: [
    'Make a draft visual from supplied chat data. Omit citations. Set asset true to embed the result in a document.',
    'For table use {columns:[text],rows:[[text]]}. For chart use {type:"bar",points:[{x,y}]}. For comparison_bars use {bars:[{label,value}]}.',
    'For chronology_chart use {events:[{time,label}]}. For process_steps use {steps:[{title,detail}]}. For stat_cards use {stats:[{label,value}]}.',
    'For people_graph use {people:[{id,name,role}],links:[{from,to,label}]}. For a custom diagram use show.',
  ].join(' '),
  check_work:
    'Check the draft for layout or file problems. This does not verify facts or legal authorities.',
  deliver_work:
    'Finish a draft and show it under the chat reply after check_work.',
  show: 'Put a self-contained HTML or SVG picture in this chat, or show a draft asset already made here. No external resources.',
};

export function agentDeclarationFor(name: AgentToolName, standalone = false) {
  const declaration = agentDeclarations[name];
  if (!standalone) return declaration;
  const properties = {
    ...(declaration.parameters.properties as Record<string, unknown>),
  };
  if (properties.title)
    properties.title = {
      type: 'string',
      description: 'A concise title for the draft.',
    };
  if (properties.kicker)
    properties.kicker = {
      type: 'string',
      description: 'Optional short label.',
    };
  return {
    ...declaration,
    description: standaloneDescriptions[name] ?? declaration.description,
    parameters: { ...declaration.parameters, properties },
  };
}

/**
 * Read one tool call from a provider reply. Returns undefined for a tool that
 * was not offered or for arguments that are not a JSON object.
 */
export function agentToolCall(
  offered: readonly AgentToolName[],
  id: unknown,
  name: unknown,
  input: unknown,
  signature?: unknown
): ModelToolCall | undefined {
  if (typeof name !== 'string') return;
  const tool = offered.find(item => item === name);
  if (!tool) return;
  if (typeof input === 'string') {
    try {
      input = input.trim() ? JSON.parse(input) : {};
    } catch {
      return;
    }
  }
  if (input === undefined || input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) return;
  // Drawings and document batches are large; other tools take short arguments.
  const limit = WORK_TOOLS.has(tool) ? 400000 : 20000;
  if (JSON.stringify(input).length > limit) return;
  return {
    id:
      typeof id === 'string' && /^[\x21-\x7e]{1,200}$/.test(id)
        ? id
        : 'ordin-' + randomUUID(),
    name: tool,
    arguments: input as Record<string, unknown>,
    ...(typeof signature === 'string' &&
    signature.length > 0 &&
    signature.length <= 200000
      ? { signature }
      : {}),
  };
}
