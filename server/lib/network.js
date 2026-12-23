import os from 'node:os';

/** 列出本机所有非回环 IPv4 地址（用于手机等局域网设备访问） */
export function lanAddresses() {
  const out = [];
  for (const [iface, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push({ iface, address: addr.address });
    }
  }
  return out;
}

export const isLanEnabled = (host) => host === '0.0.0.0' || host === '::' || host === '';

/** 列出本机可对外的 IPv6 地址（用于给手机等设备直连） */
export function globalV6Addresses() {
  const out = [];
  for (const [iface, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs || []) {
      if (addr.family !== 'IPv6') continue;
      const ip = addr.address.split('%')[0];
      if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip === '::1') continue;
      out.push({ iface, address: ip });
    }
  }
  return out;
}
