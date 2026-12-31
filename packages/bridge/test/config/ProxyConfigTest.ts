import * as assert from "node:assert/strict";
import { resolveProxyTargets, validateProxyTargets } from "../../src/config/ProxyConfig.js";

const route = {
  targetUniverse: 1,
  targetStart: 1,
  targetEnd: 16,
  sourceUniverse: 0,
  sourceStart: 101,
};
const artnet = {
  id: "a",
  name: "Node A",
  protocol: "artnet",
  delivery: "unicast",
  address: "10.0.0.5",
  routes: [route],
};
const sacn = { id: "s", protocol: "sacn", delivery: "multicast", routes: [route] };

describe("validateProxyTargets", () => {
  it("should accept valid targets and a missing section", () => {
    assert.deepEqual(validateProxyTargets(undefined), []);
    assert.deepEqual(validateProxyTargets([artnet, sacn]), []);
    const broadcast = { ...artnet, delivery: "broadcast", address: undefined };
    assert.deepEqual(validateProxyTargets([broadcast]), []);
    const full = { ...route, targetEnd: 512, sourceStart: 1 };
    assert.deepEqual(validateProxyTargets([{ ...artnet, routes: [full] }]), []);
  });

  const invalidTargets: Array<[string, unknown, RegExp]> = [
    ["a section that is no array", "x", /must be an array/],
    ["a target that is no object", ["x"], /Proxy target "#1": must be an object/],
    ["a missing id", [{ ...artnet, id: "" }], /"Node A": id must be/],
    ["a name of the wrong type", [{ ...artnet, name: 5 }], /name must be a string/],
    ["an unknown protocol", [{ ...artnet, protocol: "kinet" }], /protocol must be/],
    ["multicast for Art-Net", [{ ...artnet, delivery: "multicast" }], /"unicast" or "broadcast"/],
    ["broadcast for sACN", [{ ...sacn, delivery: "broadcast" }], /"unicast" or "multicast"/],
    ["unicast without address", [{ ...artnet, address: undefined }], /IPv4 address of one device/],
    [
      "multicast as unicast",
      [{ ...sacn, delivery: "unicast", address: "239.255.0.1" }],
      /one device/,
    ],
    ["broadcast as unicast", [{ ...artnet, address: "255.255.255.255" }], /one device/],
    ["an invalid broadcast", [{ ...artnet, delivery: "broadcast", address: "x" }], /an IPv4 addr/],
    ["a host name as address", [{ ...artnet, address: "node.local" }], /one device/],
    ["an invalid interface", [{ ...sacn, interfaceAddress: "en0" }], /interfaceAddress must be/],
    ["a missing id with its position", [{ ...artnet, id: undefined, name: "" }], /"#1": id must/],
    ["port 65536", [{ ...artnet, port: 65536 }], /port must be/],
    ["port 0", [{ ...artnet, port: 0 }], /port must be/],
    ["a priority above 200", [{ ...sacn, priority: 201 }], /priority must be 0-200/],
    ["missing routes", [{ ...artnet, routes: undefined }], /routes must be an array/],
    ["a route that is no object", [{ ...artnet, routes: [null] }], /route 1: must be an object/],
  ];
  for (const [title, targets, expected] of invalidTargets) {
    it(`should reject ${title}`, () => {
      assert.match(validateProxyTargets(targets).join("\n"), expected);
    });
  }

  const invalidRoutes: Array<[string, object, RegExp]> = [
    ["sACN universe 0", { targetUniverse: 0 }, /target universe must be 1-63999/],
    ["sACN universe 64000", { targetUniverse: 64000 }, /target universe must be 1-63999/],
    ["source universe 32768", { sourceUniverse: 32768 }, /source universe must be 0-32767/],
    ["a fractional channel", { targetStart: 1.5 }, /target channels must be/],
    ["a negative source universe", { sourceUniverse: -1 }, /source universe must be 0-32767/],
    ["target channel 0", { targetStart: 0 }, /target channels must be/],
    ["a reversed target range", { targetStart: 17 }, /target channels must be/],
    ["a target range beyond 512", { targetEnd: 513 }, /target channels must be/],
    ["a source range beyond 512", { sourceStart: 498 }, /source channels must be/],
    ["an empty source channel", { sourceStart: null }, /source channels must be/],
  ];
  for (const [title, change, expected] of invalidRoutes) {
    it(`should reject ${title}`, () => {
      const targets = [{ ...sacn, routes: [{ ...route, ...change }] }];
      assert.match(validateProxyTargets(targets).join("\n"), expected);
    });
  }

  it("should accept Art-Net target universe 0", () => {
    const targets = [{ ...artnet, routes: [{ ...route, targetUniverse: 0 }] }];
    assert.deepEqual(validateProxyTargets(targets), []);
  });

  it("should reject overlapping target channels, also next to a smaller range", () => {
    const ranges = [
      [1, 100],
      [10, 20],
      [90, 95],
    ];
    const routes = ranges.map(([targetStart, targetEnd]) => ({
      ...route,
      sourceStart: 1,
      targetStart,
      targetEnd,
    }));
    const errors = validateProxyTargets([{ ...artnet, routes }]);
    assert.equal(errors.length, 2);
    assert.match(errors[1], /1-100 and 90-95 overlap in universe 1/);
  });

  it("should reject ranges that share only one channel", () => {
    const other = { ...route, targetStart: 16, targetEnd: 20 };
    assert.match(
      validateProxyTargets([{ ...artnet, routes: [route, other] }]).join(),
      /1-16 and 16-20 overlap/,
    );
  });

  it("should not compare ranges with a wider range of another universe", () => {
    const wide = { ...route, sourceStart: 1, targetEnd: 512 };
    const second = { ...route, targetUniverse: 2 };
    const third = { ...second, targetStart: 10, targetEnd: 12 };
    const errors = validateProxyTargets([{ ...artnet, routes: [wide, second, third] }]);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /1-16 and 10-12 overlap in universe 2/);
  });

  it("should treat the default sACN port and the explicit one as the same destination", () => {
    const targets = [sacn, { ...sacn, id: "s2", port: 5568 }];
    assert.match(validateProxyTargets(targets).join(), /sacn 239\.255\.0\.1:5568 universe 1/);
  });

  it("should allow the same target channels in different universes", () => {
    const routes = [route, { ...route, targetUniverse: 2 }];
    assert.deepEqual(validateProxyTargets([{ ...artnet, routes }]), []);
  });

  it("should keep the first of two conflicting targets usable", () => {
    const usable = resolveProxyTargets([artnet, artnet]).map((t) => "config" in t);
    assert.deepEqual(usable, [true, false]);
  });

  it("should not reserve the destination of an unusable target", () => {
    const sameId = { ...artnet, address: "10.0.0.6" };
    const other = { ...sameId, id: "c" };
    const usable = resolveProxyTargets([artnet, sameId, other]).map((t) => "config" in t);
    assert.deepEqual(usable, [true, false, true]);
  });

  it("should reject duplicate ids and two targets for the same destination universe", () => {
    const other = { ...artnet, address: "10.0.0.6" };
    assert.match(validateProxyTargets([artnet, other]).join(), /used more than once/);
    const explicitPort = { ...artnet, id: "b", port: 6454 };
    assert.match(validateProxyTargets([artnet, explicitPort]).join(), /already sends to artnet/);
  });
});
