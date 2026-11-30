// Standalone replacements for the three @hatch/space-sdk helpers App.tsx
// used. In the hosted space these came from the Hatch runtime; here they are
// tiny local equivalents with the same call signatures, so App.tsx needed no
// other changes.

// The hosted version rendered a safe-area (notch) scrim strip at the top of
// the screen. Standalone, a plain strip with the same background colour does
// the same visual job.
export function SafeAreaTopScrim({
  backgroundColor,
}: {
  backgroundColor?: string;
}) {
  return (
    <div
      aria-hidden
      style={{
        height: "env(safe-area-inset-top, 0px)",
        backgroundColor,
        flexShrink: 0,
      }}
    />
  );
}

// The hosted version customised the runtime's failure-notice wording. The
// standalone client surfaces save errors inside the app itself, so this is a
// deliberate no-op kept for call compatibility.
export function setFailureNoticeText(
  _fn: (error: unknown, message: string) => string,
): void {
  // no-op — see comment above
}

// The hosted version was a build-time macro that produced per-field input
// attributes (name/id) for the action forms. Only these four fields are used
// by App.tsx; a matching `name` attribute is all the forms need.
export interface ActionFieldsShape {
  parseSpeech: { text: { name: string } };
  addEntries: {
    entries: {
      amount: { name: string };
      person: { name: string };
      item: { name: string };
    };
  };
}

export function actionFields<T = unknown>(): ActionFieldsShape {
  void (0 as unknown as T); // generic kept for call compatibility
  return {
    parseSpeech: {
      text: { name: "text" },
    },
    addEntries: {
      entries: {
        amount: { name: "amount" },
        person: { name: "person" },
        item: { name: "item" },
      },
    },
  };
}
