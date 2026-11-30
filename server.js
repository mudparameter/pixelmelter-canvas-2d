// Serves the built app (out/web) for hosts like Heroku, which run `npm run build`
// on deploy and then `npm start`. For local work, `npm run dev` is nicer.
import express from 'express'

const app = express()
app.use(express.static('out/web'))

const PORT = process.env.PORT || 3001
app.listen(PORT, () => {
  console.log(`PixelMelter running at http://localhost:${PORT}`)
})
