import { extname } from 'node:path';

const categories = {
  '视频': 'mov mp4 m4v mkv webm avi mpg mpeg mts m2ts flv wmv 3gp insv mxf',
  '图片': 'jpg jpeg heic heif png avif webp gif tif tiff dng raw cr2 cr3 nef arw bmp svg psd',
  '3D模型': 'obj mtl stl glb gltf fbx blend usdz usd usda usdc ply step stp 3mf dae 3ds abc c4d max ma mb skp',
  '音频': 'mp3 wav m4a aac flac ogg opus aiff caf wma',
  '文档': 'txt md pdf doc docx ppt pptx xls xlsx csv rtf pages key numbers epub',
  '压缩包': 'zip 7z rar tar gz bz2 xz tgz',
};

export const categoryNames = [...Object.keys(categories), '其他'];

export function category(name) {
  const extension = extname(name).slice(1).toLowerCase();
  return Object.keys(categories).find(key => categories[key].split(' ').includes(extension)) ?? '其他';
}

export function day(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
}
