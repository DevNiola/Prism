import { render, screen, fireEvent } from "@testing-library/react";
import PrintButton from "../PrintButton";

describe("PrintButton", () => {
  it("renders with correct label", () => {
    render(<PrintButton />);
    expect(screen.getByRole("button", { name: /print report/i })).toBeInTheDocument();
  });

  it("calls window.print on click", () => {
    const printSpy = jest.spyOn(window, "print").mockImplementation(() => {});
    render(<PrintButton />);
    fireEvent.click(screen.getByRole("button", { name: /print report/i }));
    expect(printSpy).toHaveBeenCalled();
    printSpy.mockRestore();
  });

  it("has no-print class to hide in print preview", () => {
    render(<PrintButton />);
    expect(screen.getByRole("button")).toHaveClass("no-print");
  });
});
