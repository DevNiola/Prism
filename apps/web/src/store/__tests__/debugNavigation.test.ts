import { useDebugNavigationStore } from "../debugNavigation";

beforeEach(() => {
  useDebugNavigationStore.getState().clear();
});

describe("debugNavigation store", () => {
  it("starts with empty history", () => {
    const { history, cursor } = useDebugNavigationStore.getState();
    expect(history).toHaveLength(0);
    expect(cursor).toBe(-1);
  });

  it("push adds to history and updates currentState", () => {
    useDebugNavigationStore.getState().push({ label: "Frame 1", frameIndex: 1 });
    const { history, currentState } = useDebugNavigationStore.getState();
    expect(history).toHaveLength(1);
    expect(currentState?.label).toBe("Frame 1");
  });

  it("back and forward traverse history correctly", () => {
    const { push, back, forward } = useDebugNavigationStore.getState();
    push({ label: "A" });
    push({ label: "B" });
    push({ label: "C" });
    back();
    expect(useDebugNavigationStore.getState().currentState?.label).toBe("B");
    back();
    expect(useDebugNavigationStore.getState().currentState?.label).toBe("A");
    forward();
    expect(useDebugNavigationStore.getState().currentState?.label).toBe("B");
  });

  it("push truncates forward history", () => {
    const { push, back } = useDebugNavigationStore.getState();
    push({ label: "A" });
    push({ label: "B" });
    push({ label: "C" });
    back();
    back();
    push({ label: "D" });
    expect(useDebugNavigationStore.getState().history.map((h) => h.label)).toEqual(["A", "D"]);
  });

  it("canGoBack and canGoForward reflect state correctly", () => {
    const { push, back } = useDebugNavigationStore.getState();
    expect(useDebugNavigationStore.getState().canGoBack).toBe(false);
    push({ label: "A" });
    expect(useDebugNavigationStore.getState().canGoBack).toBe(false);
    push({ label: "B" });
    expect(useDebugNavigationStore.getState().canGoBack).toBe(true);
    expect(useDebugNavigationStore.getState().canGoForward).toBe(false);
    back();
    expect(useDebugNavigationStore.getState().canGoForward).toBe(true);
  });
});
