// covers: TR-017
import assert from "node:assert/strict";
import {test} from "node:test";
import {estimatedAvailableSeats} from "../lib/transport/seat-availability";

const trip = {
  seats: 36, capacity: 40, estimatedAt: "2026-12-02T07:02:00.000Z",
  occupancy: {count: 21, at: "2026-12-02T07:00:00.000Z"},
};

test("staff head count estimates seats conservatively without exceeding the permitted rider limit",()=>{
  assert.equal(estimatedAvailableSeats(trip),15);
  assert.equal(estimatedAvailableSeats({...trip,capacity:30}),9);
  assert.equal(estimatedAvailableSeats({...trip,occupancy:{...trip.occupancy,count:43}}),0);
  assert.equal(estimatedAvailableSeats({...trip,occupancy:{...trip.occupancy,count:0}}),36);
});

test("missing, stale, future or unconfigured inputs leave available seats unknown",()=>{
  assert.equal(estimatedAvailableSeats({...trip,occupancy:null}),null);
  assert.equal(estimatedAvailableSeats({...trip,seats:null}),null);
  assert.equal(estimatedAvailableSeats({...trip,capacity:0}),null);
  assert.equal(estimatedAvailableSeats({...trip,estimatedAt:"2026-12-02T07:02:00.001Z"}),null);
  assert.equal(estimatedAvailableSeats({...trip,estimatedAt:"2026-12-02T06:59:59.999Z"}),null);
  assert.equal(estimatedAvailableSeats({...trip,occupancy:{...trip.occupancy,at:"not a date"}}),null);
});
