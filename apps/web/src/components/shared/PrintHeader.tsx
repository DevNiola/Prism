"use client";
import { useNetworkStore } from "@/store/network";

interface PrintHeaderProps {
  title: string;
  hash?: string;
}

export default function PrintHeader({ title, hash }: PrintHeaderProps) {
  const { network } = useNetworkStore();
  const generatedAt = new Date().toISOString();

  return (
    <div className="print-header" aria-hidden="true">
      <h1 style={{ fontSize: "16pt", margin: 0 }}>{title}</h1>
      <table style={{ marginTop: "6pt", fontSize: "9pt", borderCollapse: "collapse" }}>
        <tbody>
          <tr>
            <td style={{ paddingRight: "12pt", fontWeight: "bold" }}>Network</td>
            <td>{network}</td>
          </tr>
          {hash && (
            <tr>
              <td style={{ paddingRight: "12pt", fontWeight: "bold" }}>Transaction</td>
              <td style={{ fontFamily: "monospace" }}>{hash}</td>
            </tr>
          )}
          <tr>
            <td style={{ paddingRight: "12pt", fontWeight: "bold" }}>Generated</td>
            <td>{generatedAt}</td>
          </tr>
          <tr>
            <td style={{ paddingRight: "12pt", fontWeight: "bold" }}>Tool</td>
            <td>Prism — Soroban Transaction Debugger</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
