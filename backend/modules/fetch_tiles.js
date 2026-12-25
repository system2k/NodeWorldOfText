var WebSocket = require("ws");
var utils = require("../utils/utils.js");
var normalizeCacheTile = utils.normalizeCacheTile;
var advancedSplit = utils.advancedSplit;
var san_nbr = utils.san_nbr;

module.exports = async function(data, server, params) {
	var world = params.world;

	var memTileCache = server.memTileCache;
	var broadcastMonitorEvent = server.broadcastMonitorEvent;
	var db_tileReadPool = server.db_tileReadPool;

	var tiles = {};
	var fetchRectLimit = 50;
	var totalAreaLimit = 5000;

	var ipAddress;
	var ipAddressVal;
	var ipAddressFam;
	if(params.ws && params.ws.sdata) {
		ipAddress = params.ws.sdata.ipAddress;
		ipAddressVal = params.ws.sdata.ipAddressVal;
		ipAddressFam = params.ws.sdata.ipAddressFam;
	} else {
		ipAddress = params.ipAddress;
		ipAddressVal = params.ipAddressVal;
		ipAddressFam = params.ipAddressFam;
	}

	if(!Array.isArray(data.fetchRectangles)) return "Invalid parameters";
	var len = data.fetchRectangles.length;
	if(len >= fetchRectLimit) len = fetchRectLimit;
	var q_utf16 = data.utf16; // strip out surrogates and combining chars
	var q_array = data.array; // split content into array
	var q_content_only = data.content_only; // return an array of contents only
	var q_concat = data.concat; // (q_content_only required) return a string of joined contents, or array of joined contents (q_array)

	// if not null, return special value instead of object containing tiles
	var alt_return_obj = null;

	var total_area = 0;
	for(var v = 0; v < len; v++) {
		var rect = data.fetchRectangles[v];
		if(typeof rect != "object" || Array.isArray(rect) || rect == null) return "Invalid parameters";
		var minY = san_nbr(rect.minY);
		var minX = san_nbr(rect.minX);
		var maxY = san_nbr(rect.maxY);
		var maxX = san_nbr(rect.maxX);

		var tmp;
		if(minX > maxX) {
			tmp = minX;
			minX = maxX;
			maxX = tmp;
		}
		if(minY > maxY) {
			tmp = minY;
			minY = maxY;
			maxY = tmp;
		}
		
		var area = Math.abs(maxY - minY + 1) * Math.abs(maxX - minX + 1);
		if(area > 50 * 50) {
			return "Too many tiles";
		}

		total_area += area;

		if(total_area > totalAreaLimit) {
			return "Too many tiles";
		}

		var monPos = `minX=${minX}, minY=${minY}, maxX=${maxX}, maxY=${maxY}, area=${area}`;
		broadcastMonitorEvent("Fetch", ipAddress + " requested tiles on world '" + world.name + "' (" + world.id + "), " + monPos);

		rect.minY = minY;
		rect.minX = minX;
		rect.maxY = maxY;
		rect.maxX = maxX;
	}

	var fetchedTiles = {};
	var rateLimitIp = (ipAddressVal != null && (ipAddressFam == 4 || ipAddressFam == 6)) ? [ipAddressVal, ipAddressFam] : null;
	for(var i = 0; i < len; i++) {
		if(params.ws && params.ws.readyState !== WebSocket.OPEN) {
			return null;
		}
		var rect = data.fetchRectangles[i];

		var x1 = rect.minX;
		var y1 = rect.minY;
		var x2 = rect.maxX;
		var y2 = rect.maxY;
		for(var ty = y1; ty <= y2; ty++) {
			for(var tx = x1; tx <= x2; tx++) {
				tiles[ty + "," + tx] = null;
			}
		}
		var fetched = await db_tileReadPool.fetchRegion(world.id, x1, y1, x2, y2, rateLimitIp, (status, cancel) => {
			if(params.ws && params.ws.readyState !== WebSocket.OPEN) {
				cancel();
			}
		});
		if(params.ws && params.ws.readyState !== WebSocket.OPEN) {
			return null;
		}
		for(var t = 0; t < fetched.length; t++) {
			var tileX = fetched[t].tileX;
			var tileY = fetched[t].tileY;
			fetchedTiles[tileY + "," + tileX] = fetched[t];
		}
	}

	// normalize the retrieved tiles
	// first - we must check the cache for more up-to-date tile data
	for(var i in tiles) {
		var pos = i.split(",");
		var tileX = parseInt(pos[1]);
		var tileY = parseInt(pos[0]);
		var dbTile = fetchedTiles[i];

		var properties, content;

		if(memTileCache[world.id] && memTileCache[world.id][tileY] && memTileCache[world.id][tileY][tileX]) {
			var memTile = memTileCache[world.id][tileY][tileX];
			var normTile = normalizeCacheTile(memTile);
			properties = normTile.properties;
			content = normTile.content;
		} else if(dbTile) {
			properties = JSON.parse(dbTile.properties);
			properties.writability = dbTile.writability;
			content = dbTile.content;
		} else {
			continue;
		}

		if(q_utf16) content = advancedSplit(content, true, true).join("");
		if(q_array) content = advancedSplit(content);

		tiles[i] = {
			content,
			properties
		};
	}

	// special parameters
	if(q_content_only) {
		if(q_concat) {
			if(q_array) {
				alt_return_obj = [];
			} else {
				alt_return_obj = "";
			}
			var joinedTiles = {};
			for(var i = 0; i < len; i++) {
				var reg = data.fetchRectangles[i];
				var x1 = reg.minX;
				var y1 = reg.minY;
				var x2 = reg.maxX;
				var y2 = reg.maxY;
				for(var ty = y1; ty <= y2; ty++) {
					for(var tx = x1; tx <= x2; tx++) {
						var pos = ty + "," + tx;
						var tile = tiles[pos];
						if(!tile) continue;
						if(joinedTiles[pos]) continue;
						joinedTiles[pos] = true;
						if(q_array) {
							alt_return_obj.push(...tile.content);
						} else {
							alt_return_obj += tile.content;
						}
					}
				}
			}
		} else {
			for(var i in tiles) {
				if(!tiles[i]) continue;
				tiles[i] = tiles[i].content;
			}
		}
	}

	if(alt_return_obj !== null) {
		return {
			data: alt_return_obj
		};
	}

	return tiles;
}