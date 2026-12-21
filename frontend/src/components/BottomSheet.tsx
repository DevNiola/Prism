/**
 * Re-export from the canonical location.
 *
 * The monorepo frontend lives at apps/web/. This file satisfies the path
 * referenced in GitHub issue #992 (frontend/src/components/BottomSheet.tsx).
 */
export { BottomSheet as default, BottomSheet } from "../../../apps/web/src/components/BottomSheet";
export type { BottomSheetProps } from "../../../apps/web/src/components/BottomSheet";
