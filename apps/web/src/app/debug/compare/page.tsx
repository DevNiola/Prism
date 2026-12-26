import { Suspense } from "react";
import ComparisonView from "@/components/debug/ComparisonView";
import { Header, Footer } from "@/components";

export default function ComparePage() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />
      <main className="flex-1">
        <Suspense>
          <ComparisonView />
        </Suspense>
      </main>
      <Footer />
    </div>
  );
}
