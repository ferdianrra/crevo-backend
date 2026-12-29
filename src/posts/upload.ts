import type { FastifyRequest } from 'fastify'
import sharp from 'sharp'
import { z } from 'zod'
import { ApiError } from '../errors.js'

const metadata = z.strictObject({
  requestId: z.uuid(),
  caption: z.string().trim().max(2000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
  questions: z.array(z.string().trim().min(1).max(500)).max(10),
})

async function normalizePhoto(bytes: Buffer) {
  try {
    const image = sharp(bytes, { limitInputPixels: 20_000_000 })
    const { format } = await image.metadata()
    if (format !== 'jpeg' && format !== 'png' && format !== 'webp') throw new Error()
    return await image
      .rotate()
      .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer()
  } catch {
    throw new ApiError(400, 'invalid_photo', 'Choose a valid JPEG, PNG or WebP image.')
  }
}

export async function readPost(request: FastifyRequest) {
  if (!request.isMultipart()) {
    throw new ApiError(415, 'invalid_upload', 'Expected a multipart upload.')
  }
  let fields: unknown
  const photos: Buffer[] = []
  for await (const part of request.parts()) {
    if (part.type === 'file' && part.fieldname === 'photos') {
      photos.push(await normalizePhoto(await part.toBuffer()))
    } else if (
      part.type === 'field' &&
      part.fieldname === 'metadata' &&
      typeof part.value === 'string'
    ) {
      try {
        fields = JSON.parse(part.value)
      } catch {
        throw new ApiError(400, 'invalid_metadata', 'Invalid post metadata.')
      }
    } else {
      throw new ApiError(400, 'invalid_upload', 'Unexpected upload field.')
    }
  }
  if (!photos.length) throw new ApiError(400, 'missing_photos', 'Add at least one photo.')
  const post = metadata.parse(fields)
  const tags: string[] = []
  for (const tag of post.tags) {
    if (!tags.some((value) => value.toLowerCase() === tag.toLowerCase())) tags.push(tag)
  }
  return { ...post, tags, questions: [...new Set(post.questions)], photos }
}
