import assert from "node:assert/strict";
import { test } from "node:test";
import { outOfOrderStops, sameStopName } from "../lib/transport/stop-names";

test("names riders typed differently for one stop look alike", () => {
  for (const [a, b] of [["Paper mill circle", "Pepper mill circle"], ["Paper mill cicrle", "Paper mill circle"], ["Vidya vardhaka", "Vidhyavardhaka"],
    ["Vidhyavardakha college", "Vidya vardhka college"], ["Jayadeva Hospital", "Jaydeva hospital"], ["Bogadhi signal", "Bogadi signal"],
    ["Sathagalli", "Sathgalli depo"]]) assert.ok(sameStopName(a!, b!), `${a} ~ ${b}`);
});

test("different places do not look alike", () => {
  for (const [a, b] of [["Palahalli", "Pump house"], ["Haravu", "Koorgalli bus stop"], ["Apollo hospital", "Aggarwal Hospital"], ["K.D circle", "Sankranti circle"],
    ["Rajkumar road", "Shubodaya hospital, rajkumar road"], ["Yelwala", "Kalabharathi School,Yelwala"], ["JP Nagar", "Kamakshi hospital JP nagar"]])
    assert.ok(!sameStopName(a!, b!), `${a} !~ ${b}`);
});

test("a stop that goes back toward the first stop is flagged", () => {
  const line = [0, 2, 4, 1.5, 6].map((k, i) => ({ id: `s${i}`, lat: 12.3 + k / 111, lon: 76.6 }));
  assert.deepEqual([...outOfOrderStops(line)], ["s3"]);
  assert.equal(outOfOrderStops([...line.slice(0, 3), { id: "x", lat: null, lon: null }]).size, 0);
});
