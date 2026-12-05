export function StreakEmblem() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" class="stats-emblem">
      <path
        class="stats-emblem-back"
        d="M12 1.8c.7 3.2 2.7 5 4.5 6.9 1.7 1.8 3.3 3.8 3.3 6.9A7.8 7.8 0 0 1 12 23.2a7.8 7.8 0 0 1-7.8-7.5c0-2.7 1.2-4.7 2.7-6.2.3 1.7 1.1 2.9 2.5 3.5-.4-4 .6-8 2.6-11.2Z"
      />
      <path
        class="stats-emblem-mid"
        d="M12.3 8.4c.5 2.3 1.9 3.6 3 4.9.9 1 1.5 2.1 1.5 3.5a4.9 4.9 0 0 1-9.8.2c0-1.7.8-3 1.9-4 .2 1.1.8 1.8 1.6 2.2-.2-2.4.3-4.8 1.8-6.8Z"
      />
      <path
        class="stats-emblem-core"
        d="M12.1 14.6c.3 1.1 1 1.7 1.5 2.3.4.5.7 1 .7 1.6a2.3 2.3 0 0 1-4.6.1c0-.8.4-1.4.9-1.9.1.5.4.9.8 1-.1-1.1.1-2.2.7-3.1Z"
      />
    </svg>
  );
}

export function TokensEmblem() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" class="stats-emblem">
      <path class="stats-emblem-back" d="M3.5 12.6 12 17.4l8.5-4.8v4.6L12 22l-8.5-4.8Z" />
      <path class="stats-emblem-mid" d="M12 17.4 20.5 12.6v4.6L12 22Z" />
      <path class="stats-emblem-back" d="M3.5 6.8 12 11.6l8.5-4.8v4.4L12 16l-8.5-4.8Z" />
      <path class="stats-emblem-mid" d="M12 11.6 20.5 6.8v4.4L12 16Z" />
      <path class="stats-emblem-core" d="M12 2 20.5 6.8 12 11.6 3.5 6.8Z" />
      <path class="stats-emblem-shine" d="M12 4.2 16.6 6.8 12 9.4 7.4 6.8Z" />
    </svg>
  );
}

export function MessagesEmblem() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" class="stats-emblem">
      <path
        class="stats-emblem-back"
        d="M9 2.5h10a3 3 0 0 1 3 3v6.2a3 3 0 0 1-3 3h-.6v2.8l-3.2-2.8H9a3 3 0 0 1-3-3V5.5a3 3 0 0 1 3-3Z"
      />
      <path
        class="stats-emblem-core"
        d="M5 7.8h10a3 3 0 0 1 3 3V17a3 3 0 0 1-3 3H9.4l-3.8 3v-3H5a3 3 0 0 1-3-3v-6.2a3 3 0 0 1 3-3Z"
      />
      <circle class="stats-emblem-cut" cx="6.4" cy="13.9" r="1.15" />
      <circle class="stats-emblem-cut" cx="10" cy="13.9" r="1.15" />
      <circle class="stats-emblem-cut" cx="13.6" cy="13.9" r="1.15" />
    </svg>
  );
}
