/* MagicMirror²
 * Node Helper: MMM-Librus
 *
 * By Jakub Sobieraj
 * MIT Licensed.
 */

const NodeHelper = require("node_helper");
const Log = require("logger");
const axios = require("axios");
const cheerio = require("cheerio");
const { CookieJar } = require("tough-cookie");
const { wrapper } = require("axios-cookiejar-support");

module.exports = NodeHelper.create({
	// Override start method
	start() {
		Log.log(`Starting node helper for: ${this.name}`);
		this.config = null;
		this.accessToken = null;
		this.updateTimer = null;
		this.initialized = false;
		
		// Create axios instance with cookie jar
		const jar = new CookieJar();
		this.client = wrapper(axios.create({
			jar,
			withCredentials: true,
			headers: {
				'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
				'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
				'Accept-Language': 'pl,en-US;q=0.7,en;q=0.3',
				'Connection': 'keep-alive',
				'Upgrade-Insecure-Requests': '1'
			}
		}));
	},

	// Override socket notification handler
	socketNotificationReceived(notification, payload) {
		if (notification === "LIBRUS_INIT") {
			this.config = payload;
			this.kindergartenIds = payload.kindergartenStudentIds || {};
			this.initialize();
		} else if (notification === "LIBRUS_SUSPEND") {
			this.suspend();
		} else if (notification === "LIBRUS_RESUME") {
			this.resume();
		}
	},

	// Initialize module
	async initialize() {
		Log.info("MMM-Librus: Initializing...");
		
		try {
			await this.login();
			await this.fetchSubjects();
			
			// Set up update timer
			if (this.updateTimer) {
				clearInterval(this.updateTimer);
			}
			
			this.updateTimer = setInterval(() => {
				this.fetchSubjects();
			}, this.config.updateInterval);
			
			this.initialized = true;
		} catch (error) {
			Log.error("MMM-Librus: Initialization failed", error.message);
			this.sendSocketNotification("LIBRUS_ERROR", error.message);
		}
	},

	// Get CSRF token and redirect parameters from login page
	async getCsrfToken() {
		Log.info("MMM-Librus: Fetching CSRF token...");
		
		try {
			// Access the login page to get CSRF token and redirect params
			const response = await this.client.get("https://portal.librus.pl/rodzina", {
				maxRedirects: 5,
				validateStatus: function (status) {
					return status >= 200 && status < 400;
				}
			});
			const html = response.data;
			
			// Parse HTML to get CSRF token
			const $ = cheerio.load(html);
			const csrfToken = $('meta[name="csrf-token"]').attr('content');
			
			// Also try to get from input field
			let token = csrfToken;
			if (!token) {
				token = $('input[name="_token"]').val();
				if (token) {
					Log.info("MMM-Librus: CSRF token found in input field");
				}
			}
			
			// Get redirect parameters from form
			const redirectTo = $('input[name="redirectTo"]').val() || 'https://portal.librus.pl/rodzina/widget';
			const redirectCrc = $('input[name="redirectCrc"]').val() || '9893cce82e0d4d73259da200baa80fe4e1acaea1d513abb2e9653dc9e065dbe2';
			
			if (!token) {
				throw new Error("CSRF token not found in response");
			}
			
			Log.info("MMM-Librus: CSRF token retrieved successfully");
			return { token, redirectTo, redirectCrc };
		} catch (error) {
			Log.error("MMM-Librus: Failed to get CSRF token", error.message);
			throw error;
		}
	},

	// Login to Librus
	async login() {
		Log.info("MMM-Librus: Logging in...");
		
		try {
			// Step 1: Get CSRF token and redirect parameters
			const { token, redirectTo, redirectCrc } = await this.getCsrfToken();
			
			// Step 2: Perform login using the correct endpoint with all required parameters
			const loginData = new URLSearchParams({
				redirectTo: redirectTo,
				redirectCrc: redirectCrc,
				email: this.config.email,
				password: this.config.password,
				_token: token
			});
			
			Log.info("MMM-Librus: Sending login request...");
			
			const loginResponse = await this.client.post(
				"https://portal.librus.pl/konto-librus/login/action",
				loginData.toString(),
				{
					headers: {
						'Content-Type': 'application/x-www-form-urlencoded',
						'Referer': 'https://portal.librus.pl/rodzina',
						'Origin': 'https://portal.librus.pl',
						'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'
					},
					maxRedirects: 10,
					validateStatus: function (status) {
						return status >= 200 && status < 400; // Accept redirects
					}
				}
			);
			
			// Check if login was successful
			if (loginResponse.status === 302 || loginResponse.status === 200) {
				Log.info("MMM-Librus: Login successful, getting access token...");
				
				// Step 3: Get access token from API
				await this.getAccessToken();
				
				this.sendSocketNotification("LIBRUS_LOGIN_SUCCESS");
				return true;
			} else {
				throw new Error("Login failed: Invalid credentials or server error");
			}
		} catch (error) {
			Log.error("MMM-Librus: Login failed", error.message);
			throw new Error(`Login failed: ${error.message}`);
		}
	},

	// Get access tokens for all children
	async getAccessToken() {
		Log.info("MMM-Librus: Getting access tokens for all children...");
		
		try {
			// After successful login, get Bearer tokens from SynergiaAccounts API
			Log.info("MMM-Librus: Requesting Synergia accounts...");
			
			const authResponse = await this.client.get("https://portal.librus.pl/api/v3/SynergiaAccounts", {
				maxRedirects: 10,
				validateStatus: function (status) {
					return status >= 200 && status < 500;
				}
			});
			
			Log.info(`MMM-Librus: SynergiaAccounts response status: ${authResponse.status}`);
			
			if (authResponse.status === 200 && authResponse.data) {
				// Response format: { "accounts": [ { "accessToken": "...", ... } ] }
				if (authResponse.data.accounts && Array.isArray(authResponse.data.accounts) && authResponse.data.accounts.length > 0) {
					// Store ALL accounts
					this.accounts = authResponse.data.accounts;
					Log.info(`MMM-Librus: Found ${this.accounts.length} children accounts:`);
					this.accounts.forEach((account, index) => {
						Log.info(`   ${index + 1}. ${account.studentName} (${account.group})`);
					});
					return this.accounts;
				}
			}
			
			Log.warn("MMM-Librus: Could not retrieve accounts from response");
			this.accounts = [];
			return this.accounts;
		} catch (error) {
			Log.error("MMM-Librus: Failed to get access tokens", error.message);
			this.accounts = [];
			return this.accounts;
		}
	},

	// Fetch activity types for kindergarten (cache them)
	async fetchKindergartenActivityTypes(accessToken) {
		if (this.activityTypes) {
			return this.activityTypes; // Use cached version
		}
		
		try {
			Log.info("MMM-Librus: Fetching kindergarten activity types...");
			const response = await this.client.get("https://synergia.librus.pl/gateway/ms/kindergartens/activities-types", {
				headers: {
					'Authorization': `Bearer ${accessToken}`,
					'Accept': 'application/json'
				},
				validateStatus: () => true
			});
			
			if (response.status === 200 && response.data.activitiesTypes) {
				// Create a map of identifier -> name
				this.activityTypes = {};
				response.data.activitiesTypes.forEach(type => {
					this.activityTypes[type.identifier] = type.name;
				});
				Log.info(`MMM-Librus: Loaded ${response.data.activitiesTypes.length} activity types`);
				return this.activityTypes;
			}
		} catch (error) {
			Log.error("MMM-Librus: Failed to fetch activity types", error.message);
		}
		
		return {};
	},

	// Fetch timetables for all children
	async fetchSubjects() {
		Log.info("MMM-Librus: Fetching timetables for all children...");
		
		try {
			if (!this.accounts || this.accounts.length === 0) {
				Log.warn("MMM-Librus: No accounts available");
				this.sendSocketNotification("LIBRUS_ERROR", "No student accounts found");
				return;
			}
			
			// Get current week start (Monday)
			const now = new Date();
			const dayOfWeek = now.getDay();
			const diff = now.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1);
			const monday = new Date(now.setDate(diff));
			const weekStart = monday.toISOString().split('T')[0];
			
			Log.info(`MMM-Librus: Fetching timetables for week starting: ${weekStart}`);
			
			// Fetch timetable for each child
			const allTimetables = [];
			
			for (const account of this.accounts) {
				Log.info(`MMM-Librus: Fetching timetable for ${account.studentName}...`);
				
				// Check if this is a kindergarten account
				const isKindergarten = account.group && account.group.includes('kindergarten');
				
				try {
					const headers = {
						'Accept': 'application/json',
						'Authorization': `Bearer ${account.accessToken}`
					};
					
				if (isKindergarten) {
					// Use kindergarten API
					Log.info(`   Using kindergarten API for ${account.studentName}`);
					
					// Fetch activity types first (will be cached)
					const activityTypes = await this.fetchKindergartenActivityTypes(account.accessToken);
					
					const sunday = new Date(monday);
					sunday.setDate(monday.getDate() + 6);
					const dateTo = sunday.toISOString().split('T')[0];
					
					// Check if there's a manual override for kindergarten student ID
					let studentId = account.accountIdentifier;
					if (this.kindergartenIds && this.kindergartenIds[account.studentName]) {
						studentId = this.kindergartenIds[account.studentName];
						Log.info(`   Using manual kindergarten ID for ${account.studentName}: ${studentId}`);
					} else {
						Log.info(`   Using API kindergarten ID: ${studentId}`);
					}
					
					const kindergartenUrl = `https://synergia.librus.pl/gateway/ms/kindergartens/timetable/kindergarteners/${studentId}?dateFrom=${weekStart}&dateTo=${dateTo}`;
					
					const response = await this.client.get(kindergartenUrl, {
						headers: headers,
						validateStatus: function (status) {
							return status >= 200 && status < 500;
						}
					});
					
					if (response.status === 200) {
						allTimetables.push({
							studentName: account.studentName,
							studentId: account.id,
							studentGroup: account.group,
							timetableData: response.data,
							activityTypes: activityTypes,
							isKindergarten: true
						});
						
						const total = response.data.total || 0;
						if (total > 0) {
							Log.info(`   ✅ Kindergarten timetable fetched for ${account.studentName} (${total} entries)`);
						} else {
							Log.warn(`   ⚠️  Empty timetable for ${account.studentName} - may need manual kindergartenStudentIds in config`);
						}
					} else {
						Log.warn(`   ⚠️  Kindergarten API returned ${response.status} for ${account.studentName}`);
						allTimetables.push({
							studentName: account.studentName,
							studentId: account.id,
							studentGroup: account.group,
							timetableData: null,
							noAccess: true,
							isKindergarten: true
						});
					}
				} else {
						// Use standard school API
						const response = await this.client.get(`https://api.librus.pl/3.0/Timetables?weekStart=${weekStart}`, {
							headers: headers,
							validateStatus: function (status) {
								return status >= 200 && status < 500;
							}
						});
						
						if (response.status === 200) {
							allTimetables.push({
								studentName: account.studentName,
								studentId: account.id,
								studentGroup: account.group,
								timetableData: response.data
							});
							Log.info(`   ✅ Timetable fetched for ${account.studentName}`);
						} else {
							Log.warn(`   ⚠️  Failed to fetch for ${account.studentName}: ${response.status}`);
						}
					}
				} catch (error) {
					Log.error(`   ❌ Error fetching timetable for ${account.studentName}:`, error.message);
				}
			}
			
			if (allTimetables.length > 0) {
				this.processAllTimetables(allTimetables);
			} else {
				throw new Error("Failed to fetch any timetables");
			}
		} catch (error) {
			Log.error("MMM-Librus: Failed to fetch timetables", error.message);
			this.sendSocketNotification("LIBRUS_ERROR", `Failed to fetch timetables: ${error.message}`);
		}
	},

	// Process all children's timetables
	processAllTimetables(allTimetables) {
		Log.info("MMM-Librus: Processing timetables for all children...");
		
		try {
			const today = new Date().toISOString().split('T')[0];
			const processedData = [];
			
			for (const childData of allTimetables) {
				const { studentName, timetableData, noAccess, studentGroup, isKindergarten, activityTypes } = childData;
				
				// Check if this is kindergarten with no API access
				if (noAccess) {
					Log.info(`MMM-Librus: ${studentName} has no timetable access (${studentGroup})`);
					processedData.push({
						studentName: studentName,
						lessons: [],
						noAccess: true,
						isKindergarten: isKindergarten
					});
					continue;
				}
				
				// Process kindergarten data differently
				if (isKindergarten) {
					if (!timetableData || !timetableData.timetableEntries) {
						Log.info(`MMM-Librus: No kindergarten timetable data for ${studentName}`);
						processedData.push({
							studentName: studentName,
							lessons: [],
							isKindergarten: true
						});
						continue;
					}
					
					// Filter today's activities
					const todayActivities = timetableData.timetableEntries.filter(entry => 
						entry.date && entry.date.startsWith(today)
					);
					
					if (todayActivities.length === 0) {
						Log.info(`MMM-Librus: No activities for ${studentName} today`);
						processedData.push({
							studentName: studentName,
							lessons: [],
							isKindergarten: true
						});
						continue;
					}
					
				// Convert kindergarten activities to lesson format
				const activities = todayActivities.map((activity, index) => {
					// Get activity type name from the map
					let activityName = 'Zajęcia';
					if (activity.activityTypeIdentifier && activityTypes) {
						activityName = activityTypes[activity.activityTypeIdentifier] || activityName;
					}
					
					return {
						lessonNo: index + 1,
						timeFrom: activity.startTime || '00:00',
						timeTo: activity.endTime || '00:00',
						subject: activityName,
						subjectShort: activityName.substring(0, 8),
						teacher: activity.teacher || '',
						isCanceled: false,
						isSubstitution: false
					};
				});
					
					// Sort by time
					activities.sort((a, b) => a.timeFrom.localeCompare(b.timeFrom));
					
					Log.info(`MMM-Librus: Found ${activities.length} activities for ${studentName}`);
					
					processedData.push({
						studentName: studentName,
						lessons: activities,
						isKindergarten: true
					});
					continue;
				}
				
				// Process school data (standard)
				if (!timetableData || !timetableData.Timetable) {
					Log.warn(`MMM-Librus: No timetable data for ${studentName}`);
					processedData.push({
						studentName: studentName,
						lessons: []
					});
					continue;
				}
				
				// Get today's lessons
				const todayLessons = timetableData.Timetable[today];
				
				if (!todayLessons) {
					Log.info(`MMM-Librus: No lessons for ${studentName} today`);
					processedData.push({
						studentName: studentName,
						lessons: []
					});
					continue;
				}
				
				// Flatten the lessons array
				const allLessons = [];
				for (let i = 0; i < todayLessons.length; i++) {
					if (Array.isArray(todayLessons[i]) && todayLessons[i].length > 0) {
						todayLessons[i].forEach(lesson => {
							allLessons.push({
								lessonNo: parseInt(lesson.LessonNo) || i,
								timeFrom: lesson.HourFrom,
								timeTo: lesson.HourTo,
								subject: lesson.Subject ? lesson.Subject.Name : 'Brak',
								subjectShort: lesson.Subject ? lesson.Subject.Short : '-',
								teacher: lesson.Teacher ? `${lesson.Teacher.FirstName} ${lesson.Teacher.LastName}` : 'Brak',
								isCanceled: lesson.IsCanceled || false,
								isSubstitution: lesson.IsSubstitutionClass || false
							});
						});
					}
				}
				
				// Sort by lesson number
				allLessons.sort((a, b) => a.lessonNo - b.lessonNo);
				
				Log.info(`MMM-Librus: Found ${allLessons.length} lessons for ${studentName}`);
				
				processedData.push({
					studentName: studentName,
					lessons: allLessons
				});
			}
			
			Log.info(`MMM-Librus: Sending timetables for ${processedData.length} children to frontend`);
			this.sendSocketNotification("LIBRUS_SUBJECTS", processedData);
		} catch (error) {
			Log.error("MMM-Librus: Failed to process timetables", error.message);
			this.sendSocketNotification("LIBRUS_ERROR", `Failed to process timetables: ${error.message}`);
		}
	},

	// Suspend updates
	suspend() {
		Log.info("MMM-Librus: Suspending updates");
		if (this.updateTimer) {
			clearInterval(this.updateTimer);
			this.updateTimer = null;
		}
	},

	// Resume updates
	resume() {
		Log.info("MMM-Librus: Resuming updates");
		if (!this.updateTimer && this.initialized) {
			this.fetchSubjects();
			this.updateTimer = setInterval(() => {
				this.fetchSubjects();
			}, this.config.updateInterval);
		}
	},

	// Clean up on stop
	stop() {
		Log.info("MMM-Librus: Stopping");
		if (this.updateTimer) {
			clearInterval(this.updateTimer);
			this.updateTimer = null;
		}
	}
});

