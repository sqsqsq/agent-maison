export function fixturePackage(bundle: string, module = 'entry_test'): Buffer {
  const name = Buffer.from('module.json');
  const body = Buffer.from(JSON.stringify({ app: { bundleName: bundle }, module: { name: module } }));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(name.length, 26);
  for (const offset of [18, 22]) local.writeUInt32LE(body.length, offset);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(name.length, 28);
  for (const offset of [20, 24]) central.writeUInt32LE(body.length, offset);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}
