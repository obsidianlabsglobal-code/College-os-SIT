import { FreeTime, ListRow, SlotList, TimeSlot } from "../../app/experience/list-kit";

/** A small day drawn as a line: free time, then a class of two hours. */
export const smallDay = () => <SlotList line><FreeTime now>Free now</FreeTime><TimeSlot start="9:00 AM" hours={2}><ListRow title="Physics" tone="sky" /></TimeSlot></SlotList>;
