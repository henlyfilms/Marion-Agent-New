import { createMemo, createSignal, onSettled } from "solid-js";
import type { WfnPoint } from "./workflow-board";

export interface WorkflowCursorRoom {
  right: number;
  bottom: number;
}

const CURSOR_NAME_LEFT = 8;
const CURSOR_NAME_TOP = 17;
const CURSOR_EDGE_GAP = 4;

function Cursor(props: {
  name: string;
  color: string;
  at: WfnPoint;
  glide: number;
  ease?: string | undefined;
  leaving?: boolean | undefined;
  room: (at: WfnPoint) => WorkflowCursorRoom;
}) {
  let nameElement: HTMLSpanElement | undefined;
  const [nameSize, setNameSize] = createSignal({ width: 0, height: 0 });
  onSettled(() => {
    if (nameElement) setNameSize({ width: nameElement.offsetWidth, height: nameElement.offsetHeight });
  });
  const flip = createMemo(() => {
    const room = props.room(props.at);
    const size = nameSize();
    return {
      x: room.right < CURSOR_NAME_LEFT + size.width + CURSOR_EDGE_GAP,
      y: room.bottom < CURSOR_NAME_TOP + size.height + CURSOR_EDGE_GAP,
    };
  });
  return (
    <div
      class="wfn-peer-cursor"
      data-leaving={props.leaving ? "" : undefined}
      data-flip-x={flip().x ? "" : undefined}
      data-flip-y={flip().y ? "" : undefined}
      style={{
        "--wfn-peer": props.color,
        "--wfn-peer-feed": `${props.glide}ms`,
        "--wfn-peer-ease": props.ease,
        translate: `${props.at.x}px ${props.at.y}px`,
      }}
      aria-hidden="true"
    >
      <svg class="wfn-peer-arrow" viewBox="0 0 19 20" aria-hidden="true">
        <path d="M3.41 2.75 15.59 9.25Q17 10 15.45 10.39L9.78 11.81Q9 12 8.6 12.69L6.31 16.62Q5.5 18 5.16 16.44L2.34 3.56Q2 2 3.41 2.75Z" />
      </svg>
      <span ref={nameElement} class="wfn-peer-name">
        {props.name}
      </span>
    </div>
  );
}

export interface WorkflowBuilderSpot {
  name: string;
  color: string;
  at: WfnPoint;
  on: string | undefined;
  leaving: boolean;
}

export function BuilderCursor(props: {
  spot: WorkflowBuilderSpot;
  glide: number;
  room: (at: WfnPoint) => WorkflowCursorRoom;
}) {
  return (
    <Cursor
      name={props.spot.name}
      color={props.spot.color}
      at={props.spot.at}
      glide={props.glide}
      ease="var(--marion-ease-in-out)"
      leaving={props.spot.leaving}
      room={props.room}
    />
  );
}
