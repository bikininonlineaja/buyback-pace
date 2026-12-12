import BuybackPace from "@/components/BuybackPace";
import snapshotJson from "@/data/snapshot.json";
import type { SnapshotFile } from "@/lib/types";

const snapshot = snapshotJson as unknown as SnapshotFile;

export default function Page() {
  return <BuybackPace snapshot={snapshot} />;
}
