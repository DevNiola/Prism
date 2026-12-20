import { render, screen, fireEvent, act } from "@testing-library/react";
import Breadcrumbs from "../Breadcrumbs";
import { useDebugNavigationStore } from "@/store/debugNavigation";

beforeEach(() => {
  useDebugNavigationStore.getState().clear();
});

describe("Breadcrumbs", () => {
  it("renders static crumbs", () => {
    render(<Breadcrumbs staticCrumbs={[{ label: "Debug" }]} />);
    expect(screen.getByText("Debug")).toBeInTheDocument();
  });

  it("back and forward buttons are disabled when no history", () => {
    render(<Breadcrumbs />);
    expect(screen.getByLabelText("Go back")).toBeDisabled();
    expect(screen.getByLabelText("Go forward")).toBeDisabled();
  });

  it("shows current state in breadcrumb trail", () => {
    act(() => { useDebugNavigationStore.getState().push({ label: "Frame 1", frameIndex: 1 }); });
    render(<Breadcrumbs />);
    expect(screen.getByText("Frame 1")).toBeInTheDocument();
  });

  it("enables back button after two pushes", () => {
    act(() => {
      useDebugNavigationStore.getState().push({ label: "Frame 1", frameIndex: 1 });
      useDebugNavigationStore.getState().push({ label: "Frame 2", frameIndex: 2 });
    });
    render(<Breadcrumbs />);
    expect(screen.getByLabelText("Go back")).not.toBeDisabled();
  });

  it("navigates back when back button is clicked", () => {
    act(() => {
      useDebugNavigationStore.getState().push({ label: "Frame 1", frameIndex: 1 });
      useDebugNavigationStore.getState().push({ label: "Frame 2", frameIndex: 2 });
    });
    render(<Breadcrumbs />);
    fireEvent.click(screen.getByLabelText("Go back"));
    expect(useDebugNavigationStore.getState().currentState?.label).toBe("Frame 1");
  });
});
