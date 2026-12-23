import { expect, it } from 'vitest'
import { isTopLayer, popLayer, pushLayer } from '../../src/client/layer-stack.ts'

it('gives the keyboard to the top layer, whichever order layers leave in', () => {
  const [drawer, panel, dialog] = [{}, {}, {}]
  const onTop = () => [drawer, panel, dialog].map(isTopLayer)
  expect(onTop()).toEqual([false, false, false])
  // A second push of the same layer (an effect running twice) must not need a second pop.
  for (const layer of [drawer, panel, dialog, dialog]) pushLayer(layer)
  expect(onTop()).toEqual([false, false, true])
  popLayer(panel)
  expect(onTop()).toEqual([false, false, true])
  popLayer(dialog)
  expect(onTop()).toEqual([true, false, false])
  popLayer(drawer)
  expect(onTop()).toEqual([false, false, false])
})
