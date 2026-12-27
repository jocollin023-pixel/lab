import { execFile } from 'child_process';
import * as fs from 'fs';
import { config } from '../config';

/**
 * NVIDIA GPUs of the local host (local compute provider).
 * Detection uses nvidia-smi. Each kernel server or job gets whole devices: they are recorded on the workspace / job
 * (gpuIds) and exposed through CUDA_VISIBLE_DEVICES and, in the sandbox, by binding only those /dev/nvidia<N> files.
 * On Slurm the cluster allocates GPUs (--gres=gpu:N) and sets CUDA_VISIBLE_DEVICES itself.
 */

export interface GpuInfo {
  index: number;
  uuid: string;
  name: string;
  memoryMb: number;
  memoryUsedMb: number;
  utilization: number;
}

let cache: { at: number; gpus: GpuInfo[] } | null = null;
let pending: Promise<GpuInfo[]> | null = null;

function smi(): Promise<GpuInfo[]> {
  return new Promise((resolve) => {
    execFile(
      config.compute.nvidiaSmi,
      ['--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu', '--format=csv,noheader,nounits'],
      { timeout: 8000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve([]);

        const gpus = stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => {
            const [index, uuid, name, mem, used, util] = l.split(',').map((x) => x.trim());

            return {
              index: Number(index),
              uuid,
              name,
              memoryMb: Number(mem) || 0,
              memoryUsedMb: Number(used) || 0,
              utilization: Number(util) || 0,
            };
          })
          .filter((g) => Number.isInteger(g.index));

        resolve(gpus);
      },
    );
  });
}

/** GPUs on this host (cached for 10 s). Empty when there are none or GPU support is off (GPU_SUPPORT=none). */
export async function localGpus(): Promise<GpuInfo[]> {
  if (config.compute.gpuSupport === 'none') return [];

  if (cache && Date.now() - cache.at < 10_000) return cache.gpus;

  if (!pending)
    pending = smi().then((gpus) => {
      cache = { at: Date.now(), gpus };
      pending = null;

      return gpus;
    });

  return pending;
}

/** Choose `count` devices that nobody holds; null when not enough are free */
export function pickGpus(all: GpuInfo[], held: Set<number>, count: number): number[] | null {
  if (count <= 0) return [];

  const free = all.map((g) => g.index).filter((i) => !held.has(i));

  return free.length >= count ? free.slice(0, count) : null;
}

/** Device files a process needs for the given GPUs (sandbox binds) */
export function gpuDeviceFiles(ids: number[]): string[] {
  if (!ids.length) return [];

  const files = ids.map((i) => `/dev/nvidia${i}`);

  for (const f of ['/dev/nvidiactl', '/dev/nvidia-uvm', '/dev/nvidia-uvm-tools', '/dev/nvidia-modeset']) files.push(f);

  try {
    for (const f of fs.readdirSync('/dev/nvidia-caps')) files.push('/dev/nvidia-caps/' + f);
  } catch {}

  return files;
}

/** Environment that limits CUDA to the given devices ('' hides every GPU) */
export function gpuEnv(ids: number[]): Record<string, string> {
  const v = ids.join(',');

  return { CUDA_VISIBLE_DEVICES: v, NVIDIA_VISIBLE_DEVICES: v || 'void', LABX_GPUS: String(ids.length) };
}

export const parseGpuIds = (s: string | null | undefined) =>
  (s || '')
    .split(',')
    .filter((x) => x !== '')
    .map(Number)
    .filter(Number.isInteger);
