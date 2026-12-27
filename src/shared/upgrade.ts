/** What the owner picks for one of their changes when upgrading: keep it, or take the sample's. */
export type UpgradePick = "mine" | "sample";

/** The owner's customization note on a trigger or step, shown again when upgrading. */
export interface UpgradeCustomization {
  /** The trigger's or step's id. */
  id: string;
  name: string;
  note: string;
  /** Its step or trigger isn't in the pipeline after the upgrade. */
  gone?: true;
}

/** One place the owner changed a pipeline since it was made from its sample, to keep or give up. */
export interface UpgradeChoice {
  id: string;
  title: string;
  /** The boxes it is about, to show on the drawing. */
  boxes: string[];
  /** The new version changes the same place too. */
  sampleChanged: boolean;
  /** As text: how the sample was, how it is now, and how the new version has it. null: not there. */
  was: string | null;
  mine: string | null;
  sample: string | null;
  /** What was picked; left out until it is. */
  pick?: UpgradePick;
}
