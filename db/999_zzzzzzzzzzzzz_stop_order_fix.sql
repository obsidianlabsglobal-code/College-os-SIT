-- The office can put a bus-list route's stops in true road order (Stop places page, "Move up" / "Move down"). The pickup
-- times stay with their position, so times keep rising along the route. Only stop_order and the time move.
GRANT UPDATE (stop_order,arrival_offset_min) ON transport_route_stop TO nexus_app;
